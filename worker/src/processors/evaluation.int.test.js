import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from 'vitest';
import mongoose from 'mongoose';
import { Queue } from 'bullmq';
import { Submission } from '@proofwork/shared/models';
import { QUEUES, deliverEvaluationJob, ensureEvaluationJob } from '@proofwork/shared/queues';
import { claimSubmission, releaseExpiredLeases } from '@proofwork/shared/submissions';
import {
  clearSubmissions,
  connectTestDb,
  createSubmission,
  createTestClock,
  disconnectTestDb,
  silentLogger,
  stored,
} from '../test/db.js';
import { fails, hangs, scriptedHandler } from '../test/handlers.js';
import { REDIS_URL, connect, connectFailFast, ready } from '../test/redis.js';
import { createQueueConsumers } from '../queues/index.js';
import { createSweeper } from '../submissions/sweeper.js';

/**
 * Coordination through real BullMQ and Redis (redis-test, :6380), with scripted
 * handlers; and the real worker process with no sandbox configured, which has none.
 */
const cleanups = [];
let admin;
let queue;
let producer;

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
  producer = connectFailFast();
  await ready(producer);
  queue = new Queue(QUEUES.EVALUATION, { connection: producer });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  producer.disconnect();
  await queue.close().catch(() => {});
});

/** The worker's consumers for the execution role, with a scripted handler. */
async function startConsumers(evaluate, evaluation) {
  const consumers = createQueueConsumers({
    roles: ['execution'],
    env: { REDIS_URL },
    logger: silentLogger,
    evaluate,
    evaluation,
  });
  await consumers.start();
  let stopped = false;
  const stop = async () => {
    if (!stopped) await consumers.stop();
    stopped = true;
  };
  cleanups.push(stop);
  return { stop };
}

const sweeper = (clock) =>
  createSweeper({
    deliver: (id) => deliverEvaluationJob(queue, id, { timeoutMs: 2000 }),
    clock,
    logger: silentLogger,
  });

const jobCount = async () => {
  const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed');
  return Object.values(counts).reduce((a, b) => a + b, 0);
};

describe('coordination through BullMQ', () => {
  it('without a handler, consumes nothing: the job waits and the submission stays queued', async () => {
    const doc = await createSubmission();
    await ensureEvaluationJob(queue, String(doc._id));
    await startConsumers(null);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(await queue.getJobCounts('waiting', 'active')).toEqual({ waiting: 1, active: 0 });
    expect(await queue.getWorkersCount()).toBe(0);
    expect(await stored(doc._id)).toMatchObject({ state: 'QUEUED', claims: 0, lease: null });
  });

  it(
    'retries only as MongoDB allows, then INTERNAL_ERROR, and no job is left',
    { timeout: 30_000 },
    async () => {
      const clock = createTestClock();
      const handler = fails();
      await startConsumers(handler, { clock });
      const doc = await createSubmission({ now: clock.now() });
      const sweep = sweeper(clock);

      await vi.waitFor(
        async () => {
          await sweep();
          clock.advance(5 * 60_000); // the longest backoff
          expect((await stored(doc._id)).state).toBe('INTERNAL_ERROR');
        },
        { timeout: 20_000, interval: 100 },
      );
      await sweep();

      expect(handler.calls).toHaveLength(10);
      expect(await stored(doc._id)).toMatchObject({ claims: 10, verdict: null });
      expect(await jobCount()).toBe(0);
    },
  );

  it('gives one claim to one of two workers for the same job', async () => {
    const handler = scriptedHandler(() => new Promise((resolve) => setTimeout(resolve, 200)));
    await startConsumers(handler);
    await startConsumers(handler);
    const doc = await createSubmission();
    await ensureEvaluationJob(queue, String(doc._id));
    await queue.add(
      'evaluate',
      { submissionId: String(doc._id) },
      { jobId: 'a-duplicate', removeOnComplete: true },
    );
    await vi.waitFor(async () => expect(await jobCount()).toBe(0), { timeout: 5000 });
    expect(handler.calls).toHaveLength(1);
    expect((await stored(doc._id)).claims).toBe(1);
  });

  it('shutting down releases what it holds, and the next worker takes it', async () => {
    const clock = createTestClock();
    const first = hangs();
    // This handler never finishes, so shutting down waits only the grace period.
    const consumers = await startConsumers(first, { clock, cleanupGraceMs: 200 });
    const doc = await createSubmission({ now: clock.now() });
    await ensureEvaluationJob(queue, String(doc._id));
    await vi.waitFor(() => expect(first.calls).toHaveLength(1), { timeout: 5000 });

    const began = Date.now();
    await consumers.stop();

    expect(Date.now() - began).toBeLessThan(5000);
    expect(await stored(doc._id)).toMatchObject({ state: 'QUEUED', claims: 1, lease: null });

    const second = fails();
    await startConsumers(second, { clock });
    clock.advance(15_000);
    await sweeper(clock)();
    await vi.waitFor(() => expect(second.calls).toHaveLength(1), { timeout: 5000 });
    await vi.waitFor(async () => expect((await stored(doc._id)).claims).toBe(2));
  });

  it('after a crash, nobody claims it until the lease expires', async () => {
    const clock = createTestClock();
    // The "crashed" worker: it claimed, and nothing of it ever runs again.
    const doc = await createSubmission({ now: clock.now() });
    await claimSubmission(doc._id, { workerId: 'crashed', now: clock.now() });

    const handler = fails();
    await startConsumers(handler, { clock });
    // What BullMQ does with a crashed worker's job: offers it again at once.
    await ensureEvaluationJob(queue, String(doc._id));
    await vi.waitFor(async () => expect(await jobCount()).toBe(0), { timeout: 5000 });
    expect(handler.calls).toHaveLength(0);

    clock.advance(120_000);
    expect((await releaseExpiredLeases({ now: clock.now() })).requeued).toHaveLength(1);
    clock.advance(15_000);
    await sweeper(clock)();
    await vi.waitFor(() => expect(handler.calls).toHaveLength(1), { timeout: 5000 });
  });

  it('discards a job for a deleted submission', async () => {
    const handler = scriptedHandler();
    const doc = await createSubmission();
    await ensureEvaluationJob(queue, String(doc._id));
    await Submission.deleteMany({});
    await startConsumers(handler);
    await vi.waitFor(async () => expect(await jobCount()).toBe(0), { timeout: 5000 });
    expect(handler.calls).toEqual([]);
    expect(await Submission.countDocuments()).toBe(0);
  });
});

describe('the real worker process without a sandbox', () => {
  it('delivers submissions but never claims, judges or consumes them', async () => {
    const url = new URL(inject('mongoUri'));
    url.pathname = `/${mongoose.connection.name}`;
    const docs = [await createSubmission(), await createSubmission()];
    const child = spawn(process.execPath, ['src/index.js'], {
      cwd: fileURLToPath(new URL('../..', import.meta.url)),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
        WORKER_ROLES: 'execution,jobs',
        REDIS_URL,
        MONGODB_URI: url.toString(),
        JOB_PAYLOAD_KEY: randomBytes(32).toString('base64'),
        APP_BASE_URL: 'http://localhost:5173',
        SWEEP_INTERVAL_MS: '1000',
        // Unset, whatever worker/.env says.
        SANDBOX_DOCKER_SOCKET: '',
        SANDBOX_IMAGE: '',
      },
    });
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.stderr.on('data', (data) => (output += data));
    const exited = new Promise((resolve) => child.on('exit', resolve));
    cleanups.push(async () => {
      child.kill('SIGKILL');
      await exited;
    });

    await vi.waitFor(async () => expect(await queue.getWaitingCount()).toBe(2), {
      timeout: 15_000,
      interval: 200,
    });
    await new Promise((resolve) => setTimeout(resolve, 2500)); // more sweeps

    expect(await queue.getJobCounts('waiting', 'active', 'completed', 'failed')).toEqual({
      waiting: 2,
      active: 0,
      completed: 0,
      failed: 0,
    });
    for (const doc of docs) {
      expect(await stored(doc._id)).toMatchObject({
        state: 'QUEUED',
        claims: 0,
        lease: null,
        verdict: null,
      });
    }
    expect(output).toContain('no sandbox configured');
    expect(output).not.toContain('zqWORKERSOURCEzq');

    child.kill('SIGTERM');
    expect(await exited).toBe(0);
    expect(output).toContain('Worker stopped cleanly');
  }, 30_000);
});
