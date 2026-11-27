import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRedis } from '../config/redis.js';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
  silentLogger,
  testEnv,
} from './helpers.js';

/**
 * Public-profile rate limiting against a real Redis (redis-test container, :6380):
 *   docker compose --profile test up -d redis-test
 */
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
let redis;

beforeAll(async () => {
  await connectTestDb();
  redis = createRedis(REDIS_URL, silentLogger, { name: 'int-public' });
  if (redis.status !== 'ready') await new Promise((r) => redis.once('ready', r));
});
afterAll(async () => {
  redis.disconnect();
  await disconnectTestDb();
});
beforeEach(async () => {
  await clearDb();
  await redis.flushdb();
});

const unknown = '/api/public/profile';

describe('public-profile limit (60/min/IP) with Redis', () => {
  it('is shared across API instances: 60 requests split over two instances, then both refuse', async () => {
    const env = testEnv();
    const a = await createClient(buildTestApp({ env, rateLimitRedis: redis }).app).init();
    const b = await createClient(buildTestApp({ env, rateLimitRedis: redis }).app).init();
    for (let i = 0; i < 30; i += 1) {
      expect((await a.get(unknown)).status).toBe(404);
      expect((await b.get(unknown)).status).toBe(404);
    }
    expect((await a.get(unknown)).status).toBe(429);
    expect((await b.get(unknown)).status).toBe(429);
    const keys = await redis.keys('rl:public-profile-ip:*');
    expect(keys).toHaveLength(1); // one shared counter for this IP
  });

  it('fails OPEN if Redis is down: profiles stay readable, nothing breaks (tokens are 256-bit)', async () => {
    // Set up the student through a healthy app (registration itself fails closed without Redis).
    const env = testEnv();
    const healthy = buildTestApp({ env });
    const student = await signUp(healthy, { email: 'open@example.com' });
    const token = (await student.post('/api/students/me/public-link')).body.data.urlPath.split(
      '#',
    )[1];

    const dead = createRedis('redis://localhost:6399', silentLogger, { name: 'dead' });
    const ctx = buildTestApp({ env, rateLimitRedis: dead });
    const anon = await createClient(ctx.app).init();
    expect(
      (await anon.get('/api/public/profile', { headers: { 'X-Profile-Token': token } })).status,
    ).toBe(200);
    expect((await anon.get(unknown)).status).toBe(404);
    // …while the security-critical auth limiters still fail CLOSED.
    expect((await anon.post('/api/auth/forgot-password', { email: 'x@example.com' })).status).toBe(
      503,
    );
    dead.disconnect();
  });
});
