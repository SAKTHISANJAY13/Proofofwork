import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Queue } from 'bullmq';
import { HEARTBEAT } from '@proofwork/shared/constants';
import { QUEUES } from '@proofwork/shared/queues';
import { createRedis } from '../config/redis.js';
import { silentLogger } from '../test/helpers.js';
import { createOperationsProbe } from './operationsProbe.js';

/** The operations page's reads on a real Redis (redis-test, :6380). */
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
let redis;

beforeAll(async () => {
  redis = createRedis(REDIS_URL, silentLogger, { name: 'int-operations' });
  if (redis.status !== 'ready') await new Promise((r) => redis.once('ready', r));
});
afterAll(() => redis.disconnect());
beforeEach(() => redis.flushdb());

const beat = {
  roles: ['jobs'],
  startedAt: new Date().toISOString(),
  at: new Date().toISOString(),
  sandbox: null,
  loops: { recovery: null, evidence: null },
};

describe('operations probe', () => {
  it('reads only well-formed heartbeats', async () => {
    const probe = createOperationsProbe(redis);
    expect(await probe.workers()).toEqual([]);
    await redis.set(`${HEARTBEAT.PREFIX}a`, JSON.stringify(beat));
    await redis.set(`${HEARTBEAT.PREFIX}b`, JSON.stringify({ ...beat, host: 'secret' }));
    await redis.set(`${HEARTBEAT.PREFIX}c`, 'not json');
    expect(await probe.workers()).toEqual([beat]);
    await probe.close();
  });

  it('counts waiting and delayed jobs per queue', async () => {
    const queue = new Queue(QUEUES.EMAIL, { connection: redis });
    await queue.add('x', {});
    await queue.add('x', {}, { delay: 60_000 });
    const probe = createOperationsProbe(redis);
    expect(await probe.queues()).toEqual({
      email: { waiting: 1, active: 0, delayed: 1 },
      evaluation: { waiting: 0, active: 0, delayed: 0 },
      validation: { waiting: 0, active: 0, delayed: 0 },
    });
    await probe.close();
    await queue.close();
  });
});
