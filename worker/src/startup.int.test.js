/**
 * The real worker process, with real Redis (the redis-test container) and a real
 * replica set: what runs with and without email.
 */
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Queue } from 'bullmq';
import mongoose from 'mongoose';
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
import { HEARTBEAT } from '@proofwork/shared/constants';
import * as models from '@proofwork/shared/models';
import { EMAIL_JOB_OPTIONS, EMAIL_TEMPLATES, QUEUES } from '@proofwork/shared/queues';
import { createSubmission } from './test/db.js';
import { REDIS_URL, connect } from './test/redis.js';

const { EmailStat, EvidenceRebuild, EvidenceState, Submission, User } = models;
const ENTRY = fileURLToPath(new URL('./index.js', import.meta.url));
const database = `w_start_${randomUUID().slice(0, 8)}`;
const mongoUri = () => {
  const url = new URL(inject('mongoUri'));
  url.pathname = `/${database}`;
  return url.toString();
};

let redis;
let worker;
let output = '';

beforeAll(async () => {
  redis = connect();
  await mongoose.connect(mongoUri());
  await Promise.all(Object.values(models).map((m) => m.syncIndexes()));
});
beforeEach(async () => {
  await redis.flushdb();
  await Promise.all(Object.values(models).map((m) => m.collection.deleteMany({})));
  output = '';
});
afterEach(async () => {
  if (worker && worker.exitCode === null) {
    const exited = new Promise((resolve) => worker.once('exit', resolve));
    worker.kill('SIGTERM');
    await exited;
  }
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  redis.disconnect();
});

function start(emailTransport) {
  // Every setting given here, so a developer's worker/.env decides nothing.
  worker = spawn(process.execPath, [ENTRY], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      WORKER_ROLES: 'jobs',
      REDIS_URL,
      MONGODB_URI: mongoUri(),
      JOB_PAYLOAD_KEY: randomBytes(32).toString('base64'),
      APP_BASE_URL: 'http://localhost:5173',
      EMAIL_TRANSPORT: emailTransport,
      EMAIL_FROM: 'ProofWork <no-reply@proofwork.local>',
      SWEEP_INTERVAL_MS: '1000',
      EVIDENCE_INTERVAL_MS: '500',
      SANDBOX_DOCKER_SOCKET: '',
      SANDBOX_IMAGE: '',
    },
  });
  worker.stdout.on('data', (data) => (output += data));
  worker.stderr.on('data', (data) => (output += data));
}

/** The first beat can precede the loops' first turn; the next comes 15 s later. */
const capabilities = async () => {
  const [key] = await redis.keys(`${HEARTBEAT.PREFIX}*`);
  return key ? JSON.parse(await redis.get(key)).capabilities : null;
};
const eventually = (check) => vi.waitFor(check, { timeout: 30_000, interval: 250 });

/** A queued submission, a student due by rebuild, and one email waiting. */
async function seedWork() {
  const user = await User.create({
    email: 'worker-start@example.test',
    passwordHash: 'x',
    fullName: 'Start Test',
    role: 'STUDENT',
  });
  const submission = await createSubmission();
  await EvidenceState.collection.insertOne({ studentId: user._id, dueAt: null, failures: 0 });
  await EvidenceRebuild.create({ open: true, total: 1, requestedAt: new Date() });
  const queue = new Queue(QUEUES.EMAIL, { connection: redis });
  await queue.add(
    'send',
    { template: EMAIL_TEMPLATES.PASSWORD_CHANGED, userId: String(user._id) },
    EMAIL_JOB_OPTIONS,
  );
  return { submission, queue };
}

async function expectOtherWorkDone(submission) {
  const evaluation = new Queue(QUEUES.EVALUATION, { connection: redis });
  await eventually(async () => {
    expect(await evaluation.getJob(`submission-${submission._id}`)).toBeTruthy();
    expect(await EvidenceRebuild.findOne().lean()).toMatchObject({
      status: 'COMPLETED',
      marked: 1,
    });
    expect(await EvidenceState.countDocuments({ dueAt: { $ne: null } })).toBe(0);
  });
  await evaluation.close();
  expect((await Submission.findById(submission._id).lean()).state).toBe('QUEUED');
}

describe('worker start-up', () => {
  it('without an email provider: other work runs, and email waits untouched', async () => {
    const { submission, queue } = await seedWork();
    start('none');

    await expectOtherWorkDone(submission);
    await eventually(async () =>
      expect(await capabilities()).toMatchObject({
        email: 'disabled',
        recovery: 'ok',
        evidence: 'ok',
      }),
    );
    const [job] = await queue.getWaiting();
    expect(job.attemptsMade).toBe(0);
    expect(await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed')).toEqual(
      { waiting: 1, active: 0, delayed: 0, failed: 0, completed: 0 },
    );
    expect(await EmailStat.countDocuments()).toBe(0);
    expect(output).toContain('Email delivery is disabled');
    expect(worker.exitCode).toBeNull();
    await queue.close();
  }, 60_000);

  it('with a transport: the waiting email is sent and counted, beside the other work', async () => {
    const { submission, queue } = await seedWork();
    start('console');

    await expectOtherWorkDone(submission);
    await eventually(async () => {
      expect(await EmailStat.findOne().lean()).toMatchObject({ accepted: 1 });
      expect(await capabilities()).toMatchObject({ email: 'ok', recovery: 'ok', evidence: 'ok' });
    });
    expect(await queue.getWaitingCount()).toBe(0);
    await queue.close();
  }, 60_000);
});
