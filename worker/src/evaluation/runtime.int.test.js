/**
 * The execution role as the worker wires it, through real BullMQ and Redis
 * (redis-test, :6380) and a real database, around a **scripted sandbox**.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Queue } from 'bullmq';
import { ChallengeVersion, Evaluation, Submission } from '@proofwork/shared/models';
import { QUEUES, deliverEvaluationJob } from '@proofwork/shared/queues';
import {
  clearAll,
  connectTestDb,
  createTestClock,
  createVersion,
  disconnectTestDb,
  recordingLogger,
  silentLogger,
  stored,
  submissionFor,
} from '../test/db.js';
import { REDIS_URL, connect, connectFailFast, ready } from '../test/redis.js';
import { scriptedSandbox } from '../test/scriptedSandbox.js';
import { createQueueConsumers } from '../queues/index.js';
import { createSweeper } from '../submissions/sweeper.js';
import { createGrading } from './runtime.js';

const cleanups = [];
let admin;
let producer;
let queue;

beforeAll(async () => {
  await connectTestDb();
  admin = connect();
});
afterAll(async () => {
  admin.disconnect();
  await disconnectTestDb();
});
beforeEach(async () => {
  await clearAll();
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

async function startWorker({ sandbox = scriptedSandbox(), clock, logger = silentLogger } = {}) {
  const grading = createGrading({
    env: { REDIS_URL },
    logger,
    sandbox,
    clock,
    checkIntervalMs: 50,
    cleanupIntervalMs: 50,
  });
  const consumers = createQueueConsumers({
    roles: ['execution'],
    env: { REDIS_URL },
    logger,
    ...grading.consumers,
  });
  await consumers.start();
  let stopped = false;
  const stop = async () => {
    if (!stopped) {
      stopped = true;
      await consumers.stop();
    }
  };
  cleanups.push(stop);
  return { sandbox, grading, stop };
}

const deliver = (doc) => deliverEvaluationJob(queue, String(doc._id), { timeoutMs: 2000 });
const waitingJobs = () => queue.getWaitingCount();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const eventually = (assertion) => vi.waitFor(assertion, { timeout: 8000, interval: 25 });
const completed = (doc) =>
  eventually(async () => expect((await stored(doc._id)).state).toBe('COMPLETED'));

async function queued(versionOver, submissionOver) {
  const version = await createVersion(versionOver);
  return { version, doc: await submissionFor(version, submissionOver) };
}

describe('the execution role', () => {
  it('grades a delivered submission', async () => {
    const { doc } = await queued();
    await startWorker();
    await deliver(doc);
    await completed(doc);
    expect(await stored(doc._id)).toMatchObject({ verdict: 'ACCEPTED', claims: 1, faults: 0 });
    expect(await Evaluation.countDocuments()).toBe(1);
    await eventually(async () => expect(await queue.getJobCounts('active')).toEqual({ active: 0 }));
  });

  it('takes no job while the sandbox can’t be used, using no claim', async () => {
    const sandbox = scriptedSandbox();
    sandbox.state.up = false;
    const { logger, lines } = recordingLogger();
    const { doc } = await queued();
    await deliver(doc);
    await startWorker({ sandbox, logger });
    await pause(500);

    expect(await waitingJobs()).toBe(1);
    expect(await stored(doc._id)).toMatchObject({ state: 'QUEUED', claims: 0 });
    expect(lines.join('')).toContain('evaluation is paused');

    sandbox.state.up = true;
    await completed(doc);
    expect(await stored(doc._id)).toMatchObject({ claims: 1, faults: 0 });
  });

  it('stops taking jobs when the sandbox goes away mid-evaluation: no fault, no more claims', async () => {
    let release;
    const sandbox = scriptedSandbox();
    sandbox.state.hold = new Promise((resolve) => (release = resolve));
    const clock = createTestClock();
    const first = await queued({}, { now: clock.now() });
    const second = await queued({}, { now: clock.now() });
    await startWorker({ sandbox, clock });
    await deliver(first.doc);
    await eventually(() => expect(sandbox.state.runs).toHaveLength(1));
    await deliver(second.doc);

    sandbox.state.up = false;
    sandbox.state.hold = null;
    release();
    await eventually(async () => expect((await stored(first.doc._id)).state).toBe('QUEUED'));
    await pause(500);
    expect(await stored(first.doc._id)).toMatchObject({ claims: 1, faults: 0 });
    expect(await stored(second.doc._id)).toMatchObject({ state: 'QUEUED', claims: 0 });
    expect(await Evaluation.countDocuments()).toBe(0);

    sandbox.state.up = true;
    clock.advance(60_000);
    await createSweeper({ deliver: (id) => deliver({ _id: id }), clock, logger: silentLogger })();
    await completed(first.doc);
    await completed(second.doc);
  });

  it('gives up after three failures on a working sandbox, and grades the others', async () => {
    const sandbox = scriptedSandbox();
    sandbox.state.failing.add('13 0\n');
    const clock = createTestClock();
    const broken = await queued(
      { tests: [{ visibility: 'PUBLIC', input: '13 0\n', expectedOutput: '13' }] },
      { now: clock.now() },
    );
    const fine = await queued({}, { now: clock.now() });
    await startWorker({ sandbox, clock });
    const sweep = createSweeper({
      deliver: (id) => deliver({ _id: id }),
      clock,
      logger: silentLogger,
    });
    await deliver(fine.doc);

    await vi.waitFor(
      async () => {
        await sweep();
        clock.advance(5 * 60_000);
        expect((await stored(broken.doc._id)).state).toBe('INTERNAL_ERROR');
      },
      { timeout: 10_000, interval: 100 },
    );
    expect(await stored(broken.doc._id)).toMatchObject({
      claims: 3,
      faults: 3,
      verdict: null,
      failure: { reason: 'EVALUATION_FAULTS' },
    });
    await completed(fine.doc);
    expect(await Evaluation.countDocuments()).toBe(1);
  });

  it('leaves a submission queued until its version is validated', async () => {
    const clock = createTestClock();
    const { doc, version } = await queued({ validatedAt: null }, { now: clock.now() });
    await startWorker({ clock });
    await deliver(doc);
    await eventually(async () => expect(await waitingJobs()).toBe(0));
    await pause(200);
    expect(await stored(doc._id)).toMatchObject({ state: 'QUEUED', claims: 0 });

    await ChallengeVersion.updateOne(
      { _id: version._id, state: 'PUBLISHED', validatedAt: null },
      { $set: { validatedAt: clock.now() } },
      { timestamps: false },
    );
    await deliver(doc);
    await completed(doc);
  });

  it('uses no claim when the sandbox went away while the worker was idle', async () => {
    const sandbox = scriptedSandbox();
    const first = await queued();
    const second = await queued();
    await startWorker({ sandbox });
    await deliver(first.doc);
    await completed(first.doc); // taking jobs, and the sandbox was fine

    sandbox.state.up = false; // nothing has noticed yet
    await deliver(second.doc);
    await eventually(async () => expect(await waitingJobs()).toBe(0));
    await pause(300);
    expect(await stored(second.doc._id)).toMatchObject({ state: 'QUEUED', claims: 0 });
  });

  it('stores one result when Redis loses everything mid-evaluation', async () => {
    let release;
    const sandbox = scriptedSandbox();
    sandbox.state.hold = new Promise((resolve) => (release = resolve));
    const { doc } = await queued();
    await startWorker({ sandbox });
    await deliver(doc);
    await eventually(() => expect(sandbox.state.runs).toHaveLength(1));

    await admin.flushdb();
    await deliver(doc); // what the sweeper would do: the job is gone
    sandbox.state.hold = null;
    release();

    await completed(doc);
    await pause(300);
    expect(await stored(doc._id)).toMatchObject({ verdict: 'ACCEPTED', claims: 1 });
    expect(await Evaluation.countDocuments()).toBe(1);
  });

  it('releases its claim on shutdown without a fault; the next worker grades it', async () => {
    const sandbox = scriptedSandbox();
    sandbox.state.hold = new Promise(() => {});
    const clock = createTestClock();
    const { doc } = await queued({}, { now: clock.now() });
    const first = await startWorker({ sandbox, clock });
    await deliver(doc);
    await eventually(() => expect(sandbox.state.runs).toHaveLength(1));

    const began = Date.now();
    await first.stop();
    expect(Date.now() - began).toBeLessThan(5000);
    expect(await stored(doc._id)).toMatchObject({ state: 'QUEUED', claims: 1, faults: 0 });

    await startWorker({ clock });
    await deliver(doc);
    await completed(doc);
    expect(await stored(doc._id)).toMatchObject({ claims: 2 });
    expect(await Evaluation.find().lean()).toMatchObject([{ claim: 2 }]);
  });

  it('stores one result when two workers get the same submission', async () => {
    const { doc } = await queued();
    await startWorker();
    await startWorker();
    await deliver(doc);
    await queue.add(
      'evaluate',
      { submissionId: String(doc._id) },
      { jobId: 'a-duplicate', removeOnComplete: true },
    );
    await completed(doc);
    await pause(300);
    expect(await Evaluation.countDocuments()).toBe(1);
    expect(await stored(doc._id)).toMatchObject({ claims: 1 });
    expect(await Submission.countDocuments({ state: 'COMPLETED' })).toBe(1);
  });
});
