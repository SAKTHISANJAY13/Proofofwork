import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { openSealed, seal } from '@proofwork/shared/crypto';
import { EMAIL_JOB_OPTIONS, QUEUES } from '@proofwork/shared/queues';
import { createEmailProcessor } from '../../../worker/src/processors/email.js';
import { createRedisRelay } from '../../../worker/src/test/redis.js';
import { createRedis } from '../config/redis.js';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  silentLogger,
  testEnv,
} from '../test/helpers.js';
import { createEmailQueue } from './emailQueue.js';

/**
 * The API's email producer when Redis fails under it (redis-test, :6380). The consumer
 * used here is the worker's own email processor.
 */
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
const KEY = randomBytes(32);
const job = (n = 1, token = `token-${n}`) => ({
  template: 'VERIFY_EMAIL',
  userId: String(n).padStart(24, '0'),
  sealedToken: seal(KEY, token),
});

let redis;
let inspector;
const cleanups = [];

const ready = (client) =>
  client.status === 'ready' ? Promise.resolve() : new Promise((r) => client.once('ready', r));

beforeAll(async () => {
  await connectTestDb();
  redis = createRedis(REDIS_URL, silentLogger, { name: 'int-email-direct' });
  await ready(redis);
  inspector = new Queue(QUEUES.EMAIL, { connection: redis });
});
afterAll(async () => {
  await inspector.close();
  redis.disconnect();
  await disconnectTestDb();
});
beforeEach(async () => {
  await clearDb();
  await redis.flushdb();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

const queued = () =>
  inspector.getJobs(['waiting', 'active', 'delayed', 'completed', 'failed', 'paused']);

function producer(connection) {
  const emailQueue = createEmailQueue(connection);
  cleanups.push(() => emailQueue.close().catch(() => {}));
  return emailQueue;
}

/** The API's kind of connection, through a relay that can take Redis away. */
async function throughRelay(options) {
  const relay = await createRedisRelay(options);
  const client = createRedis(relay.url, silentLogger, { name: 'int-email-relayed' });
  cleanups.push(async () => {
    client.disconnect();
    await relay.close();
  });
  await ready(client);
  return { relay, client };
}

/** What BullMQ does when its connection drops during set-up: its INFO is rejected. */
const failSetUpOnce = () =>
  vi.spyOn(redis, 'info').mockRejectedValueOnce(new Error('connection lost'));

describe('API email queue: a failed set-up', () => {
  it('is recovered from, and the job is queued unchanged', async () => {
    const info = failSetUpOnce();
    const emailQueue = producer(redis);
    const email = job(1, 'the-secret-token');
    await expect(emailQueue.enqueue(email)).rejects.toThrow('connection lost');

    await emailQueue.enqueue(email);

    const jobs = await queued();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toEqual(email); // the same sealed bytes, nothing added
    expect(openSealed(KEY, jobs[0].data.sealedToken)).toBe('the-secret-token');
    expect(jobs[0].opts).toMatchObject(EMAIL_JOB_OPTIONS);
    expect(info).toHaveBeenCalledTimes(2);
  });

  it('queues nothing for the failed requests, and each later email once', async () => {
    failSetUpOnce();
    const emailQueue = producer(redis);
    const failed = await Promise.allSettled([1, 2, 3, 4, 5].map((n) => emailQueue.enqueue(job(n))));
    expect(failed.map((r) => r.status)).toEqual(Array(5).fill('rejected'));
    expect(await queued()).toEqual([]);

    await Promise.all([6, 7, 8].map((n) => emailQueue.enqueue(job(n))));

    // Nothing from the failed attempts turns up later, and nothing is doubled.
    expect((await queued()).map((j) => Number(j.data.userId)).sort()).toEqual([6, 7, 8]);
  });

  it('still refuses anything but a valid payload afterwards', async () => {
    failSetUpOnce();
    const emailQueue = producer(redis);
    await expect(emailQueue.enqueue(job())).rejects.toThrow('connection lost');
    await expect(emailQueue.enqueue({ ...job(), email: 'someone@example.com' })).rejects.toThrow(
      /Unrecognized key/,
    );
    expect(await queued()).toEqual([]);
  });
});

describe('API email queue: Redis dropping, for real', () => {
  it('during set-up: registration emails are delivered again without restarting the API', async () => {
    const { relay, client } = await throughRelay({
      outageDuringSetup: { connection: 'int-email-relayed', awayMs: 1000 },
    });
    const env = testEnv();
    const ctx = buildTestApp({ env, emailQueue: producer(client) });
    await vi.waitFor(() => expect(relay.tripped()).toBe(true));
    await vi.waitFor(() => expect(client.status).toBe('ready'), { timeout: 10_000 });

    const browser = await createClient(ctx.app).init();
    const res = await browser.post('/api/auth/register', {
      email: 'recovered@example.com',
      password: STRONG_PASSWORD,
      fullName: 'Recovered User',
      role: 'STUDENT',
    });
    expect(res.status).toBe(202);

    // The worker's processor delivers it, exactly once, with a link that works.
    const sent = [];
    const workerRedis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    const worker = new Worker(
      QUEUES.EMAIL,
      createEmailProcessor({
        env: { APP_BASE_URL: 'http://localhost:5173' },
        logger: silentLogger,
        jobKey: Buffer.from(env.JOB_PAYLOAD_KEY, 'base64'),
        redis,
        transport: { send: async (message) => sent.push(message) },
      }),
      { connection: workerRedis },
    );
    cleanups.push(async () => {
      await worker.close(true);
      workerRedis.disconnect();
    });
    await vi.waitFor(async () => expect(await queued()).toEqual([]), { timeout: 10_000 });

    expect(sent.map((m) => m.to)).toEqual(['recovered@example.com']);
    const token = sent[0].text.match(/\/verify-email#token=([\w-]+)/)[1];
    expect((await browser.post('/api/auth/verify-email', { token })).status).toBe(204);
  });

  it('after a healthy start: fails at once, queues nothing late, then works again', async () => {
    const { relay, client } = await throughRelay();
    const emailQueue = producer(client);
    // Set up at start-up, before any email: BullMQ records the queue once it has.
    await vi.waitFor(async () => expect(await redis.exists('bull:email:meta')).toBe(1));

    await relay.cut();
    await vi.waitFor(() => expect(client.status).not.toBe('ready'));
    const began = Date.now();
    await expect(emailQueue.enqueue(job(1))).rejects.toThrow();
    expect(Date.now() - began).toBeLessThan(2000);

    await relay.restore();
    await vi.waitFor(() => expect(client.status).toBe('ready'), { timeout: 10_000 });
    expect(await queued()).toEqual([]);
    await emailQueue.enqueue(job(2));
    expect((await queued()).map((j) => Number(j.data.userId))).toEqual([2]);
  });
});
