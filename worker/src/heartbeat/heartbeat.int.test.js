import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEARTBEAT } from '@proofwork/shared/constants';
import { heartbeatSchema } from '@proofwork/shared/queues';
import { REDIS_URL, connect, ready } from '../test/redis.js';
import { createHeartbeat } from './index.js';

let redis;
beforeAll(async () => {
  redis = connect();
  await ready(redis);
});
afterAll(() => redis.disconnect());
beforeEach(() => redis.flushdb());

const keys = () => redis.keys(`${HEARTBEAT.PREFIX}*`);
const start = (options) => {
  const heartbeat = createHeartbeat({
    redisUrl: REDIS_URL,
    roles: ['execution', 'jobs'],
    sandbox: async () => 'not-configured',
    logger: { debug: () => {} },
    intervalMs: 50,
    ...options,
  });
  heartbeat.start();
  return heartbeat;
};

describe('the worker heartbeat', () => {
  it('writes only the agreed fields, expiring by itself, and removes it on stop', async () => {
    const heartbeat = start();
    heartbeat.succeeded('evidence');
    await vi.waitFor(async () => expect(await keys()).toHaveLength(1));
    const [key] = await keys();
    const value = heartbeatSchema.parse(JSON.parse(await redis.get(key)));
    expect(value).toMatchObject({ roles: ['execution', 'jobs'], sandbox: 'not-configured' });
    expect(value.loops.evidence).not.toBeNull();
    expect(value.loops.recovery).toBeNull();
    const ttl = await redis.pttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(HEARTBEAT.TTL_MS);
    await heartbeat.stop();
    expect(await keys()).toEqual([]);
  });

  it('disappears when it stops beating', async () => {
    const heartbeat = start({ intervalMs: 60_000, ttlMs: 100 });
    await vi.waitFor(async () => expect(await keys()).toHaveLength(1));
    await vi.waitFor(async () => expect(await keys()).toEqual([]), { timeout: 3_000 });
    await heartbeat.stop();
  });
});
