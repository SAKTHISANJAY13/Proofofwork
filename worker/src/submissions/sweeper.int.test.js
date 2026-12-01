import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Queue, Worker } from 'bullmq';
import { Submission } from '@proofwork/shared/models';
import { QUEUES, deliverEvaluationJob, ensureEvaluationJob } from '@proofwork/shared/queues';
import { claimSubmission, releaseSubmission } from '@proofwork/shared/submissions';
import {
  clearSubmissions,
  connectTestDb,
  createSubmission,
  createTestClock,
  disconnectTestDb,
  silentLogger,
  stored,
} from '../test/db.js';
import { REDIS_URL, connect, connectFailFast, createRedisRelay, ready } from '../test/redis.js';
import { createSubmissionRecovery } from './index.js';
import { createSweeper } from './sweeper.js';

/**
 * Delivery and recovery through a real Redis and BullMQ (redis-test, :6380):
 *   docker compose --profile test up -d redis-test
 */
const MINUTE = 60_000;
const cleanups = [];
let admin;

beforeAll(async () => {
  await connectTestDb();
  admin = connect();
});
afterAll(async () => {
  admin.disconnect();
  await disconnectTestDb();
});
beforeEach(async () => {
  await clearSubmissions();
  await admin.flushdb();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

/** A producer queue on its own connection, closed after the test. */
async function producer(url) {
  const connection = connectFailFast(url);
  const queue = new Queue(QUEUES.EVALUATION, { connection });
  queue.on('error', () => {});
  cleanups.push(async () => {
    connection.disconnect();
    await queue.close().catch(() => {});
  });
  if (!url) await ready(connection);
  return { connection, queue };
}

/** A consumer that exists only here, to leave jobs finished, failed or locked. */
function consumer(processor, options = {}) {
  const connection = connect();
  const worker = new Worker(QUEUES.EVALUATION, processor, { connection, ...options });
  worker.on('error', () => {});
  cleanups.push(async () => {
    await worker.close(true);
    connection.disconnect();
  });
  return worker;
}

async function setup() {
  const clock = createTestClock();
  const { queue } = await producer();
  const sweeperOn = (target, timeoutMs = 2000) =>
    createSweeper({
      deliver: (id) => deliverEvaluationJob(target, id, { timeoutMs }),
      clock,
      logger: silentLogger,
    });
  const add = () => createSubmission({ now: clock.now() });
  const waiting = async () => (await queue.getWaiting()).map((j) => j.id).sort();
  const jobId = (doc) => `submission-${doc._id}`;
  return { clock, queue, sweeperOn, sweep: sweeperOn(queue), add, waiting, jobId };
}

describe('the job in Redis', () => {
  it('holds only the submission id: no source code or anything about the student', async () => {
    const { sweep, add, queue, jobId } = await setup();
    const doc = await add();
    await sweep();

    const job = await queue.getJob(jobId(doc));
    expect(job.data).toEqual({ submissionId: String(doc._id) });
    expect(job.opts).toMatchObject({ attempts: 1, removeOnComplete: true, removeOnFail: true });

    // Every key and value in Redis, as text.
    const dump = [];
    for (const key of await admin.keys('*')) {
      const type = await admin.type(key);
      const read = {
        hash: () => admin.hgetall(key),
        list: () => admin.lrange(key, 0, -1),
        set: () => admin.smembers(key),
        zset: () => admin.zrange(key, 0, -1),
        stream: () => admin.xrange(key, '-', '+'),
        string: () => admin.get(key),
      }[type];
      dump.push(key, JSON.stringify(await read()));
    }
    const text = dump.join('\n');
    expect(text).toContain(String(doc._id));
    for (const secret of [
      'zqWORKERSOURCEzq',
      'int main',
      String(doc.studentId),
      doc.sourceHash,
      doc.requestId,
      'sum-of-two',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('is added once, however often and concurrently it is delivered', async () => {
    const { queue, add, waiting, jobId } = await setup();
    const doc = await add();
    const id = String(doc._id);
    await Promise.all(Array.from({ length: 20 }, () => ensureEvaluationJob(queue, id)));
    expect(await ensureEvaluationJob(queue, id)).toBe('present');
    expect(await waiting()).toEqual([jobId(doc)]);
  });

  it.each(['completed', 'failed'])(
    'is removed and added again if a %s copy was kept (it would block redelivery)',
    async (state) => {
      const { queue, add, waiting, jobId } = await setup();
      const doc = await add();
      const id = jobId(doc);
      // Kept on purpose, as a job added by other settings would be.
      await queue.add('evaluate', { submissionId: String(doc._id) }, { jobId: id });
      const worker = consumer(async () => {
        if (state === 'failed') throw new Error('consumer failed');
      });
      await vi.waitFor(async () => expect(await queue.getJobState(id)).toBe(state));
      await worker.close();

      // BullMQ on its own ignores the new job.
      await queue.add('evaluate', { submissionId: String(doc._id) }, { jobId: id });
      expect(await queue.getJobState(id)).toBe(state);

      expect(await ensureEvaluationJob(queue, String(doc._id))).toBe('added');
      expect(await queue.getJobState(id)).toBe('waiting');
      expect(await waiting()).toEqual([id]);
    },
  );

  it('leaves a job a consumer is working on alone', async () => {
    const { queue, add, jobId } = await setup();
    const doc = await add();
    await ensureEvaluationJob(queue, String(doc._id));
    let finish;
    consumer(() => new Promise((resolve) => (finish = resolve)));
    await vi.waitFor(async () => expect(await queue.getJobState(jobId(doc))).toBe('active'));
    expect(await ensureEvaluationJob(queue, String(doc._id))).toBe('present');
    expect(await queue.getJobState(jobId(doc))).toBe('active');
    finish();
  });

  it('disappears once consumed, so a later delivery is possible', async () => {
    const { queue, add, jobId } = await setup();
    const doc = await add();
    await ensureEvaluationJob(queue, String(doc._id));
    consumer(async () => {
      throw new Error('fails');
    });
    await vi.waitFor(async () => expect(await queue.getJobState(jobId(doc))).toBe('unknown'));
    expect(await ensureEvaluationJob(queue, String(doc._id))).toBe('added');
  });
});

describe('recovery through the sweeper', () => {
  it('delivers a stored submission nobody delivered (the API stopped after saving)', async () => {
    const { sweep, add, waiting, jobId } = await setup();
    const doc = await add();
    expect(await waiting()).toEqual([]);
    await sweep();
    expect(await waiting()).toEqual([jobId(doc)]);
  });

  it('recreates a deleted job once the submission is due again', async () => {
    const { sweep, add, queue, waiting, jobId, clock } = await setup();
    const doc = await add();
    await sweep();
    await queue.remove(jobId(doc));
    await sweep();
    expect(await waiting()).toEqual([]); // not due yet
    clock.advance(MINUTE);
    await sweep();
    expect(await waiting()).toEqual([jobId(doc)]);
  });

  it('rebuilds the queue after Redis loses everything, keeping claim counts', async () => {
    const { sweep, add, waiting, jobId, clock } = await setup();
    const docs = [await add(), await add(), await add()];
    const { token } = await claimSubmission(docs[0]._id, { workerId: 'w', now: clock.now() });
    await releaseSubmission(docs[0]._id, { token, now: clock.now() });
    clock.advance(15_000);
    await sweep();
    expect(await waiting()).toHaveLength(3);

    await admin.flushdb();
    expect(await waiting()).toEqual([]);
    clock.advance(5 * MINUTE);
    await sweep();

    expect(await waiting()).toEqual(docs.map(jobId).sort());
    expect((await stored(docs[0]._id)).claims).toBe(1);
    expect((await stored(docs[1]._id)).claims).toBe(0);
  });

  it('never gives a recreated job more claims than MongoDB allows', async () => {
    const { sweep, add, queue, waiting, jobId, clock } = await setup();
    const doc = await add();
    for (let i = 0; i < 10; i += 1) {
      await sweep();
      expect(await waiting()).toEqual([jobId(doc)]);
      const { token } = await claimSubmission(doc._id, { workerId: 'w', now: clock.now() });
      await releaseSubmission(doc._id, { token, now: clock.now() });
      await queue.obliterate({ force: true }); // lose the job each time
      clock.advance(5 * MINUTE); // the longest backoff
    }
    await sweep();
    expect(await waiting()).toEqual([]);
    expect(await claimSubmission(doc._id, { workerId: 'w', now: clock.now() })).toBeNull();
    expect(await stored(doc._id)).toMatchObject({ state: 'INTERNAL_ERROR', claims: 10 });
  });

  it('gives exactly one job per submission with concurrent sweepers', async () => {
    const { sweeperOn, add, waiting, jobId } = await setup();
    const docs = [];
    for (let i = 0; i < 30; i += 1) docs.push(await add());
    const others = [(await producer()).queue, (await producer()).queue];
    await Promise.all(others.concat(others).map((queue) => sweeperOn(queue)()));
    expect(await waiting()).toEqual(docs.map(jobId).sort());
    expect(await Submission.countDocuments({ 'dispatch.deliveries': 1 })).toBe(30);
  });
});

describe('Redis outages', () => {
  it('times out when Redis can’t be reached', async () => {
    const { queue } = await producer('redis://127.0.0.1:6399');
    const started = Date.now();
    await expect(
      deliverEvaluationJob(queue, '0123456789abcdef01234567', { timeoutMs: 500 }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('records failures during an outage and delivers on the same connection afterwards', async () => {
    const { sweeperOn, add, waiting, jobId, clock } = await setup();
    const relay = await createRedisRelay();
    cleanups.push(relay.close);
    const { queue, connection } = await producer(relay.url);
    await ready(connection);
    const sweep = sweeperOn(queue, 500);

    const before = await add();
    expect(await sweep()).toMatchObject({ delivered: 1 });

    await relay.cut();
    const during = [await add(), await add()];
    for (let i = 0; i < 3; i += 1) {
      expect(await sweep()).toMatchObject({ delivered: 0, deliveryFailed: 1 });
      clock.advance(15_000);
    }
    expect(await Submission.countDocuments({ state: 'QUEUED', claims: 0 })).toBe(3);

    await relay.restore();
    await ready(connection);
    await vi.waitFor(
      async () => {
        clock.advance(15_000);
        await sweep();
        expect(await waiting()).toEqual([before, ...during].map(jobId).sort());
      },
      { timeout: 15_000, interval: 200 },
    );
  });
});

describe('Redis dropping while the sweeper’s queue is being set up', () => {
  it('doesn’t stop recovery: stored submissions are delivered once Redis is back', async () => {
    const { add, waiting, jobId, clock } = await setup();
    const relay = await createRedisRelay({
      outageDuringSetup: { connection: 'worker-sweeper', awayMs: 1000 },
    });
    cleanups.push(relay.close);
    const docs = [await add(), await add()];
    const recovery = createSubmissionRecovery({
      env: { REDIS_URL: relay.url, SWEEP_INTERVAL_MS: 200 },
      logger: silentLogger,
      clock,
    });
    cleanups.push(() => recovery.stop());
    recovery.start();

    await vi.waitFor(
      async () => {
        clock.advance(15_000); // past the wait after a failed delivery
        expect(await waiting()).toEqual(docs.map(jobId).sort());
      },
      { timeout: 12_000, interval: 250 },
    );
    expect(relay.tripped()).toBe(true);
    for (const doc of docs) {
      expect(await stored(doc._id)).toMatchObject({ state: 'QUEUED', claims: 0 });
    }
  });
});

describe('the recovery service the worker runs', () => {
  const env = (url) => ({ REDIS_URL: url, SWEEP_INTERVAL_MS: 1000 });

  it('sweeps on its timer, and a restarted one carries on', async () => {
    const { add, waiting, jobId } = await setup();
    const first = createSubmissionRecovery({ env: env(REDIS_URL), logger: silentLogger });
    first.start();
    const one = await add();
    await vi.waitFor(async () => expect(await waiting()).toEqual([jobId(one)]), {
      timeout: 5000,
    });
    await first.stop();

    const two = await add();
    const second = createSubmissionRecovery({ env: env(REDIS_URL), logger: silentLogger });
    second.start();
    await vi.waitFor(async () => expect(await waiting()).toEqual([jobId(one), jobId(two)].sort()), {
      timeout: 5000,
    });
    await second.stop();
  });

  it('starts while Redis is away, and stops cleanly', async () => {
    const recovery = createSubmissionRecovery({
      env: env('redis://127.0.0.1:6399'),
      logger: silentLogger,
    });
    await createSubmission();
    recovery.start();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const started = Date.now();
    await recovery.stop();
    expect(Date.now() - started).toBeLessThan(4000);
    expect(await Submission.countDocuments({ state: 'QUEUED', claims: 0 })).toBe(1);
  });
});
