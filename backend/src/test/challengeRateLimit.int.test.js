import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRedis } from '../config/redis.js';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  seedUser,
  silentLogger,
  testEnv,
} from './helpers.js';

/**
 * The challenge read limit against a real Redis (redis-test container, :6380):
 *   docker compose --profile test up -d redis-test
 */
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
let redis;

beforeAll(async () => {
  await connectTestDb();
  redis = createRedis(REDIS_URL, silentLogger, { name: 'int-challenges' });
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

/** The same signed-in browser, talking to another API instance. */
async function sameBrowser(app, client) {
  const other = await createClient(app).init();
  for (const [name, cookie] of client.jar) other.setCookie(name, cookie.value, cookie.path);
  return other;
}

describe('challenge read limit (120/min/user) with Redis', () => {
  it('is counted per account across API instances', async () => {
    const env = testEnv();
    const first = buildTestApp({ env, rateLimitRedis: redis });
    const student = await seedUser(first, { email: 'reader@example.com', role: 'STUDENT' });
    const other = await seedUser(first, { email: 'other@example.com', role: 'STUDENT' });
    const second = await sameBrowser(
      buildTestApp({ env, rateLimitRedis: redis }).app,
      student.client,
    );
    for (let i = 0; i < 60; i += 1) {
      expect((await student.client.get('/api/challenges')).status).toBe(200);
      expect((await second.get('/api/challenges')).status).toBe(200);
    }
    expect((await student.client.get('/api/challenges')).status).toBe(429);
    expect((await second.get('/api/challenges/anything')).status).toBe(429);
    expect((await other.client.get('/api/challenges')).status).toBe(200);
    expect(await redis.keys('rl:challenge-read-user:*')).toHaveLength(2);
  });

  it('fails OPEN if Redis is down: challenges stay readable', async () => {
    const env = testEnv();
    const healthy = buildTestApp({ env });
    const student = await seedUser(healthy, { email: 'open@example.com', role: 'STUDENT' });
    const dead = createRedis('redis://localhost:6399', silentLogger, { name: 'dead' });
    const client = await sameBrowser(
      buildTestApp({ env, rateLimitRedis: dead }).app,
      student.client,
    );
    expect((await client.get('/api/challenges')).status).toBe(200);
    expect((await client.get('/api/challenges/nothing-here')).status).toBe(404);
    dead.disconnect();
  });
});
