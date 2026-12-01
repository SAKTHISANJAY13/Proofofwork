/**
 * Submissions graded end to end: real worker, real queue (redis-test, :6380), real
 * database and the real sandbox. Needs `docker compose --profile test up -d redis-test`.
 */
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
import { ChallengeValidation, Evaluation, Submission } from '@proofwork/shared/models';
import { QUEUES, deliverEvaluationJob } from '@proofwork/shared/queues';
import { releaseExpiredLeases } from '@proofwork/shared/submissions';
import { createGrading } from '../../src/evaluation/runtime.js';
import { createQueueConsumers } from '../../src/queues/index.js';
import {
  SOURCE_MARKER,
  clearAll,
  connectTestDb,
  createTestClock,
  createVersion,
  disconnectTestDb,
  recordingLogger,
  silentLogger,
  stored,
  submissionFor,
} from '../../src/test/db.js';
import { REDIS_URL, connect, connectFailFast, ready } from '../../src/test/redis.js';
import { containersLeft, inVm, realSandbox, socketPath } from './sandbox.js';

const cleanups = [];
let admin;
let producer;
let queue;
let imageId;

beforeAll(async () => {
  imageId = (await realSandbox()).imageId;
  await connectTestDb();
  admin = connect();
});
afterAll(async () => {
  admin.disconnect();
  await disconnectTestDb();
  expect(await containersLeft()).toBe(0);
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

/** Every key in the test Redis with its value, as one string. */
async function redisContents() {
  const parts = [];
  for (const key of await admin.keys('*')) {
    const type = await admin.type(key);
    const read = {
      string: () => admin.get(key),
      hash: () => admin.hgetall(key),
      list: () => admin.lrange(key, 0, -1),
      set: () => admin.smembers(key),
      zset: () => admin.zrange(key, 0, -1),
      stream: () => admin.xrange(key, '-', '+'),
    }[type];
    parts.push(key, JSON.stringify(read ? await read() : type));
  }
  return parts.join('\n');
}

const env = () => ({ REDIS_URL, SANDBOX_DOCKER_SOCKET: socketPath, SANDBOX_IMAGE: imageId });

async function startWorker({ clock, logger = silentLogger, evaluation = {} } = {}) {
  const grading = createGrading({ env: env(), logger, clock, checkIntervalMs: 500 });
  const consumers = createQueueConsumers({
    roles: ['execution'],
    env: { REDIS_URL },
    logger,
    ...grading.consumers,
    evaluation: { ...grading.consumers.evaluation, ...evaluation },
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
  return { stop };
}

const deliver = (doc) => deliverEvaluationJob(queue, String(doc._id), { timeoutMs: 2000 });
const eventually = (assertion, timeout = 60_000) =>
  vi.waitFor(assertion, { timeout, interval: 100 });
const completed = (doc) =>
  eventually(async () => expect((await stored(doc._id)).state).toBe('COMPLETED'));

const HEAD = `// ${SOURCE_MARKER}\n#include <bits/stdc++.h>\nusing namespace std;\n`;
const solution = (body) => `${HEAD}int main() { long long a, b; cin >> a >> b;\n${body}\n}\n`;

const TESTS = [
  { visibility: 'PUBLIC', input: '1 2\n', expectedOutput: '3\n' },
  { visibility: 'HIDDEN', input: '700100017 800200029\n', expectedOutput: '1500300046\n' },
  { visibility: 'HIDDEN', input: '-5 5\n', expectedOutput: '0\n' },
];

const PROGRAMS = {
  ACCEPTED: solution('cout << a + b << "\\n";'),
  WRONG_ANSWER: solution('cout << (a < 0 ? 1 : a + b) << "  \\n\\n";'),
  COMPILATION_ERROR: solution('cout << missing;'),
  RUNTIME_ERROR: solution('if (a > 100) return 9; cout << a + b;'),
  TIME_LIMIT_EXCEEDED: solution(
    'if (a > 100) { volatile long x = 0; for (;;) x = x + 1; } cout << a + b;',
  ),
  MEMORY_LIMIT_EXCEEDED: solution(
    'if (a > 100) { vector<vector<char>> all; for (;;) all.emplace_back(1 << 22, 1); } cout << a + b;',
  ),
};

async function submit(verdicts, over = {}) {
  const version = await createVersion({
    tests: TESTS,
    limits: { timeLimitMs: 500, memoryLimitMb: 64 },
  });
  const docs = {};
  for (const verdict of verdicts) {
    docs[verdict] = await submissionFor(version, { sourceCode: PROGRAMS[verdict], ...over });
  }
  return docs;
}

describe('grading real programs through the queue', () => {
  it('reaches each verdict, with results that hold no hidden data', async () => {
    const docs = await submit(Object.keys(PROGRAMS));
    const { logger, lines } = recordingLogger();
    await startWorker({ logger });
    for (const doc of Object.values(docs)) await deliver(doc);
    for (const doc of Object.values(docs)) await completed(doc);

    for (const [verdict, doc] of Object.entries(docs)) {
      expect(await stored(doc._id), verdict).toMatchObject({ verdict, claims: 1, faults: 0 });
    }
    const results = Object.fromEntries((await Evaluation.find().lean()).map((e) => [e.verdict, e]));
    expect(results.ACCEPTED).toMatchObject({ testsPassed: 3, testsTotal: 3, score: 100 });
    expect(results.ACCEPTED.engine).toMatchObject({ imageId, runtime: 'runsc' });
    expect(results.ACCEPTED.tests[0].outputPreview).toBe('3\n');
    expect(results.WRONG_ANSWER).toMatchObject({
      testsPassed: 2,
      firstFailure: { visibility: 'HIDDEN', verdict: 'WRONG_ANSWER' },
    });
    expect(results.COMPILATION_ERROR.compileOutput).toContain("'missing' was not declared");
    expect(results.RUNTIME_ERROR).toMatchObject({ testsPassed: 2, runtimeError: null });
    expect(results.TIME_LIMIT_EXCEEDED.testsPassed).toBe(2);
    expect(results.MEMORY_LIMIT_EXCEEDED.testsPassed).toBe(2);

    expect(JSON.stringify(Object.values(results))).not.toMatch(/700100017|800200029|1500300046/);
    // Nothing of the code or the tests is ever put in Redis.
    expect(await redisContents()).not.toMatch(new RegExp(`${SOURCE_MARKER}|700100017|1500300046`));
    expect(lines.join('')).not.toMatch(new RegExp(`${SOURCE_MARKER}|700100017|1500300046|missing`));
    expect(await containersLeft()).toBe(0);
  });

  it('releases on shutdown mid-run without a fault, and the next worker finishes', async () => {
    const clock = createTestClock();
    const { TIME_LIMIT_EXCEEDED: doc } = await submit(['TIME_LIMIT_EXCEEDED'], {
      now: clock.now(),
    });
    const first = await startWorker({ clock });
    await deliver(doc);
    await eventually(async () => expect((await stored(doc._id)).state).toBe('PROCESSING'));
    await first.stop();

    expect(await stored(doc._id)).toMatchObject({ state: 'QUEUED', claims: 1, faults: 0 });
    expect(await containersLeft()).toBe(0);

    await startWorker({ clock });
    await deliver(doc);
    await completed(doc);
    expect(await stored(doc._id)).toMatchObject({ verdict: 'TIME_LIMIT_EXCEEDED', claims: 2 });
    expect(await Evaluation.countDocuments()).toBe(1);
  });

  it('uses no claim while Docker is down, and grades when it is back', async () => {
    const { ACCEPTED: doc } = await submit(['ACCEPTED']);
    await inVm('sudo systemctl stop docker.socket docker.service');
    cleanups.push(() => inVm('sudo systemctl start docker.socket docker.service'));
    await startWorker();
    await deliver(doc);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await stored(doc._id)).toMatchObject({ state: 'QUEUED', claims: 0, faults: 0 });

    await inVm('sudo systemctl start docker.socket docker.service');
    await completed(doc);
    expect(await stored(doc._id)).toMatchObject({ verdict: 'ACCEPTED', claims: 1, faults: 0 });
  });

  it('survives Docker being stopped during an evaluation: no verdict, no fault', async () => {
    const clock = createTestClock();
    const { TIME_LIMIT_EXCEEDED: doc } = await submit(['TIME_LIMIT_EXCEEDED'], {
      now: clock.now(),
    });
    await startWorker({ clock });
    await deliver(doc);
    await eventually(async () => expect((await stored(doc._id)).state).toBe('PROCESSING'));
    await inVm('sudo systemctl stop docker.socket docker.service');
    cleanups.push(() => inVm('sudo systemctl start docker.socket docker.service'));

    await eventually(async () => expect((await stored(doc._id)).state).toBe('QUEUED'));
    expect(await stored(doc._id)).toMatchObject({ claims: 1, faults: 0, verdict: null });
    expect(await Evaluation.countDocuments()).toBe(0);

    await inVm('sudo systemctl start docker.socket docker.service');
    clock.advance(60_000);
    await new Promise((resolve) => setTimeout(resolve, 1500)); // the next health check
    await deliver(doc);
    await completed(doc);
    expect(await stored(doc._id)).toMatchObject({ verdict: 'TIME_LIMIT_EXCEEDED', claims: 2 });
  });
});

describe('checking reference solutions with the real compiler', () => {
  const reference = (body) => ({ language: 'cpp17', sourceCode: solution(body) });
  const publish = (referenceSolution) =>
    createVersion({
      tests: TESTS,
      limits: { timeLimitMs: 500, memoryLimitMb: 64 },
      validatedAt: null,
      referenceSolution,
    });
  const check = (version) =>
    ChallengeValidation.findOne({ challengeVersionId: version._id }).lean();

  it('validates a right one and grades what waited for it; records why others fail', async () => {
    const right = await publish(reference('cout << a + b << "\\n";'));
    const wrong = await publish(reference('cout << a - b;'));
    // One that doesn't compile.
    const broken = await publish(reference('cout << undeclared;'));
    const missing = await publish(null);
    const waiting = await submissionFor(right, { sourceCode: PROGRAMS.ACCEPTED });
    const stuck = await submissionFor(wrong, { sourceCode: PROGRAMS.ACCEPTED });

    await startWorker();
    await deliver(waiting);
    await deliver(stuck);
    for (const version of [right, wrong, broken, missing]) {
      await eventually(async () => expect(await check(version)).not.toBeNull());
    }

    expect(await check(right)).toMatchObject({
      status: 'PASSED',
      imageId,
      compiler: expect.stringContaining('g++ 14.2.0'),
    });
    expect(await check(wrong)).toMatchObject({ status: 'FAILED', reason: 'TESTS_FAILED' });
    expect(await check(broken)).toMatchObject({ reason: 'COMPILATION_FAILED' });
    expect((await check(broken)).compileOutput).toContain('main.cpp');
    expect(await check(missing)).toMatchObject({ reason: 'NO_REFERENCE_SOLUTION' });

    // Validation made the waiting submission due; the sweeper's part is played here.
    await deliver(waiting);
    await completed(waiting);
    expect(await stored(waiting._id)).toMatchObject({ verdict: 'ACCEPTED' });
    expect(await stored(stuck._id)).toMatchObject({ state: 'QUEUED', claims: 0 });
  });
});

describe('the real worker process with the sandbox', () => {
  function launch() {
    const url = new URL(inject('mongoUri'));
    url.pathname = `/${mongoose.connection.name}`;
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
        ...env(),
      },
    });
    const output = { text: '' };
    child.stdout.on('data', (data) => (output.text += data));
    child.stderr.on('data', (data) => (output.text += data));
    const exited = new Promise((resolve) => child.on('exit', resolve));
    cleanups.push(async () => {
      child.kill('SIGKILL');
      await exited;
    });
    return { child, output, exited };
  }

  it('finds waiting submissions, grades them and stops cleanly', async () => {
    const docs = await submit(['ACCEPTED', 'WRONG_ANSWER']);
    const { child, output, exited } = launch();
    for (const doc of Object.values(docs)) await completed(doc);

    expect(await stored(docs.ACCEPTED._id)).toMatchObject({ verdict: 'ACCEPTED' });
    expect(await stored(docs.WRONG_ANSWER._id)).toMatchObject({ verdict: 'WRONG_ANSWER' });
    expect(output.text).toContain('Submission evaluated');
    expect(output.text).not.toMatch(new RegExp(`${SOURCE_MARKER}|700100017|1500300046`));

    child.kill('SIGTERM');
    expect(await exited).toBe(0);
    expect(output.text).toContain('Worker stopped cleanly');
  });

  it('can be killed outright mid-run: the lease expires and another worker finishes', async () => {
    const { TIME_LIMIT_EXCEEDED: doc } = await submit(['TIME_LIMIT_EXCEEDED']);
    const first = launch();
    await eventually(async () => expect((await stored(doc._id)).state).toBe('PROCESSING'));
    first.child.kill('SIGKILL');
    await first.exited;
    expect(await stored(doc._id)).toMatchObject({ state: 'PROCESSING', claims: 1, verdict: null });

    // Nobody may take it while the lease runs. Then it is recovered (here with a clock
    // set past the lease instead of waiting two minutes).
    const later = new Date(Date.now() + 3 * 60_000);
    expect((await releaseExpiredLeases({ now: later })).requeued).toEqual([String(doc._id)]);
    await Submission.updateOne(
      { _id: doc._id, state: 'QUEUED' },
      { $set: { 'dispatch.nextAttemptAt': new Date() } },
    );

    launch();
    // The queue still holds the dead worker's job until it notices (about a minute).
    await eventually(async () => expect((await stored(doc._id)).state).toBe('COMPLETED'), 150_000);
    expect(await stored(doc._id)).toMatchObject({
      verdict: 'TIME_LIMIT_EXCEEDED',
      claims: 2,
      faults: 0,
    });
    expect(await Evaluation.find().lean()).toMatchObject([{ claim: 2 }]);
    // What the killed worker's container left is removed once its time is over.
    await eventually(async () => expect(await containersLeft()).toBe(0), 90_000);
  });
});
