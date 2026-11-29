import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Submission } from '@proofwork/shared/models';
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
import { makeAdmin, setupSkills } from './challenges.js';
import { SUBMISSIONS, publishChallenge, submitBody } from './submissions.js';

/**
 * The submission limits against a real Redis (redis-test container, :6380):
 *   docker compose --profile test up -d redis-test
 */
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
let redis;

beforeAll(async () => {
  await connectTestDb();
  redis = createRedis(REDIS_URL, silentLogger, { name: 'int-submissions' });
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

async function setup() {
  const env = testEnv();
  const ctx = buildTestApp({ env, rateLimitRedis: redis });
  const admin = await makeAdmin(ctx);
  await publishChallenge(admin, await setupSkills());
  const student = await seedUser(ctx, { email: 'limit@example.com', role: 'STUDENT' });
  return { env, ctx, student };
}

describe('submission limits with Redis (5/min and 100/day per student)', () => {
  it('counts a minute across API instances', async () => {
    const { env, ctx, student } = await setup();
    const second = await sameBrowser(
      buildTestApp({ env, rateLimitRedis: redis }).app,
      student.client,
    );
    const clients = [student.client, second, student.client, second, student.client];
    for (const client of clients) {
      expect((await client.post(SUBMISSIONS, submitBody())).status).toBe(202);
    }
    expect((await second.post(SUBMISSIONS, submitBody())).status).toBe(429);
    const other = await seedUser(ctx, { email: 'free@example.com', role: 'STUDENT' });
    expect((await other.client.post(SUBMISSIONS, submitBody())).status).toBe(202);
    expect(await Submission.countDocuments()).toBe(6);
  });

  it('allows the hundredth submission of a day and refuses the next', async () => {
    const { student } = await setup();
    expect((await student.client.post(SUBMISSIONS, submitBody())).status).toBe(202);
    const key = `rl:submit-day:${student.id}`;
    // The window is a day long.
    expect(await redis.pttl(key)).toBeGreaterThan(23 * 60 * 60 * 1000);

    await redis.set(key, '99', 'KEEPTTL');
    expect((await student.client.post(SUBMISSIONS, submitBody())).status).toBe(202);
    const refused = await student.client.post(SUBMISSIONS, submitBody());
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('RATE_LIMITED');
    expect(await Submission.countDocuments()).toBe(2);
  });

  it('fails CLOSED if Redis is down: nothing is stored, reading still works', async () => {
    const { env, student } = await setup();
    const dead = createRedis('redis://localhost:6399', silentLogger, { name: 'dead' });
    const client = await sameBrowser(
      buildTestApp({ env, rateLimitRedis: dead }).app,
      student.client,
    );
    const res = await client.post(SUBMISSIONS, submitBody());
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(await Submission.countDocuments()).toBe(0);
    expect((await client.get(SUBMISSIONS)).status).toBe(200);
    dead.disconnect();
  });
});
