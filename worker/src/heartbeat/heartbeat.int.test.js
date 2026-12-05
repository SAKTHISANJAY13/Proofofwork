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

  const read = async () =>
    Promise.all(
      (await keys()).map(async (key) => heartbeatSchema.parse(JSON.parse(await redis.get(key)))),
    );

  it('keeps each process’s own: stopping one leaves the other’s', async () => {
    const old = start({ roles: ['jobs'] });
    const newer = start({ roles: ['execution'] });
    await vi.waitFor(async () => expect(await keys()).toHaveLength(2));
    await old.stop();
    expect((await read()).map((w) => w.roles)).toEqual([['execution']]);
    await newer.stop();
  });

  it('beats on, but says failing, when a loop has stopped finishing', async () => {
    let now = Date.parse('2026-06-01T00:00:00Z');
    const heartbeat = start({
      roles: ['jobs'],
      sandbox: async () => null,
      clock: { now: () => new Date(now) },
      intervals: { recovery: 1000, evidence: 1000 },
      consumers: () => ({ email: 'stopped' }),
    });
    heartbeat.succeeded('recovery');
    await vi.waitFor(async () =>
      expect((await read())[0]?.capabilities).toEqual({
        email: 'stopped',
        recovery: 'ok',
        evidence: 'starting',
      }),
    );
    now += 10 * 60_000;
    await vi.waitFor(async () =>
      expect((await read())[0].capabilities).toMatchObject({
        recovery: 'failing',
        evidence: 'failing',
      }),
    );
    await heartbeat.stop();
  });
});
