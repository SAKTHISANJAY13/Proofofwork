import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Queue } from 'bullmq';
import { QUEUES } from '@proofwork/shared/queues';
import { createRedis } from '../config/redis.js';
import { createEmailQueue } from '../lib/emailQueue.js';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  silentLogger,
} from './helpers.js';

/**
 * Integration tests against a real Redis (the redis-test container, port 6380):
 *   docker compose --profile test up -d redis-test
 */
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
let redis;

const waitReady = (client) =>
  client.status === 'ready' ? Promise.resolve() : new Promise((r) => client.once('ready', r));

beforeAll(async () => {
  await connectTestDb();
  redis = createRedis(REDIS_URL, silentLogger, { name: 'int-test' });
  await waitReady(redis);
});
afterAll(async () => {
  redis.disconnect();
  await disconnectTestDb();
});
beforeEach(async () => {
  await clearDb();
  await redis.flushdb();
});

const register = (client, email) =>
  client.post('/api/auth/register', {
    email,
    password: STRONG_PASSWORD,
    fullName: 'Int User',
    role: 'STUDENT',
  });

describe('real BullMQ email queue (I-01, API half)', () => {
  it('register enqueues a job in Redis with a sealed token and no email address', async () => {
    const emailQueue = createEmailQueue(redis);
    const ctx = buildTestApp({ emailQueue });
    const client = await createClient(ctx.app).init();
    expect((await register(client, 'queue@example.com')).status).toBe(202);

    const inspect = new Queue(QUEUES.EMAIL, { connection: redis });
    const [job] = await inspect.getJobs(['waiting']);
    expect(job.data.template).toBe('VERIFY_EMAIL');
    expect(job.data.sealedToken).toBeTruthy();
    expect(JSON.stringify(job.data)).not.toContain('queue@example.com');
    expect(job.opts).toMatchObject({ attempts: 3, removeOnComplete: true, removeOnFail: true });
    await inspect.close();
    await emailQueue.close();
  });
});

describe('Redis-backed rate limits (I-02)', () => {
  it('returns 429 with Retry-After once the limit is hit', async () => {
    const ctx = buildTestApp({ rateLimitRedis: redis });
    const client = await createClient(ctx.app).init();
    const login = () =>
      client.post('/api/auth/login', { email: 'nobody@example.com', password: STRONG_PASSWORD });
    for (let i = 0; i < 5; i += 1) expect((await login()).status).toBe(401);
    const blocked = await login();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    // Keys hold an HMAC of the email, never the address itself (G-02).
    const keys = await redis.keys('rl:*');
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.join(' ')).not.toContain('nobody@example.com');
  });
});

describe('fail closed when Redis is down (I-03)', () => {
  it('login, register and forgot-password return 503 instead of skipping rate limits', async () => {
    const deadRedis = createRedis('redis://localhost:6399', silentLogger, { name: 'dead' });
    const ctx = buildTestApp({ rateLimitRedis: deadRedis });
    const client = await createClient(ctx.app).init();
    const responses = [
      await client.post('/api/auth/login', { email: 'x@example.com', password: STRONG_PASSWORD }),
      await register(client, 'y@example.com'),
      await client.post('/api/auth/forgot-password', { email: 'z@example.com' }),
    ];
    for (const res of responses) {
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    }
    deadRedis.disconnect();
  });
});
