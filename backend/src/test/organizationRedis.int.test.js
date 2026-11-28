import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Queue } from 'bullmq';
import { OrganizationInvite } from '@proofwork/shared/models';
import { decodeKey32, openSealed, sha256 } from '@proofwork/shared/crypto';
import { QUEUES } from '@proofwork/shared/queues';
import { createRedis } from '../config/redis.js';
import { createEmailQueue } from '../lib/emailQueue.js';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  silentLogger,
  testEnv,
} from './helpers.js';
import { ORGS, INVITES, makeOrg } from './organizations.js';

/**
 * Organization invitations against a real Redis (redis-test container, :6380):
 *   docker compose --profile test up -d redis-test
 */
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
let redis;

beforeAll(async () => {
  await connectTestDb();
  redis = createRedis(REDIS_URL, silentLogger, { name: 'int-orgs' });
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

/** The same signed-in browser, pointed at another API instance. */
async function sameBrowser(app, client) {
  const other = await createClient(app).init();
  for (const [name, cookie] of client.jar) other.setCookie(name, cookie.value, cookie.path);
  return other;
}

describe('invitation email job in real Redis', () => {
  it('holds the invitation id and a sealed token: no address, no plain token', async () => {
    const emailQueue = createEmailQueue(redis);
    const ctx = buildTestApp({ emailQueue });
    const { orgId, owner } = await makeOrg(ctx);
    const res = await owner.client.post(`${ORGS}/${orgId}/invites`, {
      email: 'queued@example.com',
      role: 'RECRUITER',
    });
    expect(res.status).toBe(201);

    const inspect = new Queue(QUEUES.EMAIL, { connection: redis });
    const [job] = await inspect.getJobs(['waiting']);
    expect(Object.keys(job.data).sort()).toEqual(['inviteId', 'sealedToken', 'template']);
    expect(job.data).toMatchObject({ template: 'ORG_INVITE', inviteId: res.body.data.id });
    expect(job.opts).toMatchObject({ removeOnComplete: true, removeOnFail: true });
    expect(JSON.stringify(job.data)).not.toContain('queued@example.com');
    const token = openSealed(decodeKey32(ctx.env.JOB_PAYLOAD_KEY), job.data.sealedToken);
    expect((await OrganizationInvite.findById(res.body.data.id).lean()).tokenHash).toBe(
      sha256(token),
    );
    expect(JSON.stringify(job.data)).not.toContain(token);
    await inspect.close();
    await emailQueue.close();
  });
});

describe('organization limits with Redis', () => {
  it('the invitation limit is shared by API instances and keyed by organization', async () => {
    const env = testEnv();
    const a = buildTestApp({ env, rateLimitRedis: redis });
    const b = buildTestApp({ env, rateLimitRedis: redis });
    const { orgId, owner } = await makeOrg(a);
    const onB = await sameBrowser(b.app, owner.client);
    const send = (client, i) =>
      client.post(`${ORGS}/${orgId}/invites`, { email: `n${i}@example.com`, role: 'RECRUITER' });

    for (let i = 0; i < 20; i += 1) {
      expect((await send(i % 2 ? owner.client : onB, i)).status).toBe(201);
    }
    expect((await send(owner.client, 20)).status).toBe(429);
    expect((await send(onB, 21)).status).toBe(429);
    expect(await redis.keys('rl:org-invite:*')).toEqual([`rl:org-invite:${orgId}`]);
  });

  it('every organization limit fails CLOSED when Redis is down', async () => {
    const env = testEnv();
    const healthy = buildTestApp({ env });
    const { orgId, owner } = await makeOrg(healthy);
    const dead = createRedis('redis://localhost:6399', silentLogger, { name: 'dead' });
    const ctx = buildTestApp({ env, rateLimitRedis: dead });
    const client = await sameBrowser(ctx.app, owner.client);
    const token = 'a-token-that-never-existed-000000';

    const results = [
      await client.post(`${ORGS}/${orgId}/invites`, {
        email: 'x@example.com',
        role: 'RECRUITER',
      }),
      await client.post(`${INVITES}/preview`, { token }),
      await client.post(`${INVITES}/accept`, { token }),
      await client.post(ORGS, { name: 'Never' }),
    ];
    expect(results.map((r) => r.status)).toEqual([503, 503, 503, 503]);
    expect(await OrganizationInvite.countDocuments()).toBe(0);
    // Reading is not rate limited, so it keeps working.
    expect((await client.get(`${ORGS}/me`)).status).toBe(200);
    dead.disconnect();
  });
});
