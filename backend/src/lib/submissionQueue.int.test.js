import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Queue } from 'bullmq';
import { QUEUES } from '@proofwork/shared/queues';
import { createRedis } from '../config/redis.js';
import { silentLogger } from '../test/helpers.js';
import { createSubmissionQueue } from './submissionQueue.js';

/** The API's producer on its real kind of Redis connection (redis-test, :6380). */
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
const ID = '0123456789abcdef01234567';
let redis;
let inspector;

beforeAll(async () => {
  redis = createRedis(REDIS_URL, silentLogger, { name: 'int-queue' });
  if (redis.status !== 'ready') await new Promise((r) => redis.once('ready', r));
  inspector = new Queue(QUEUES.EVALUATION, { connection: redis });
});
afterAll(async () => {
  await inspector.close();
  redis.disconnect();
});
beforeEach(() => redis.flushdb());
afterEach(() => vi.restoreAllMocks());

describe('API submission queue', () => {
  it('adds one job per submission, carrying only its id', async () => {
    const queue = createSubmissionQueue(redis);
    await queue.deliver(ID);
    await queue.deliver(ID);
    const jobs = await inspector.getWaiting();
    expect(jobs.map((j) => [j.id, j.data])).toEqual([[`submission-${ID}`, { submissionId: ID }]]);
    await queue.close();
  });

  it('rejects anything that isn’t a submission id, before it reaches Redis', async () => {
    const queue = createSubmissionQueue(redis);
    await expect(queue.deliver('int main(){}')).rejects.toThrow();
    expect(await redis.keys('*submission-*')).toEqual([]);
    await queue.close();
  });

  it('recovers when setting the queue up failed once', async () => {
    // What a connection lost at that moment does: BullMQ's one INFO is rejected, and
    // it keeps that rejection for the life of the Queue instance.
    const info = vi.spyOn(redis, 'info').mockRejectedValueOnce(new Error('connection lost'));
    const queue = createSubmissionQueue(redis);
    await expect(queue.deliver(ID)).rejects.toThrow('connection lost');

    await queue.deliver(ID);

    expect((await inspector.getWaiting()).map((j) => j.id)).toEqual([`submission-${ID}`]);
    expect(info).toHaveBeenCalledTimes(2);
    await queue.close();
    expect(redis.status).toBe('ready'); // the caller's connection stays open
  });

  it.each([
    ['unreachable', 'redis://127.0.0.1:6399'],
    ['not answering', 'redis://10.255.255.1:6379'],
  ])('gives up within the timeout when Redis is %s', async (_name, url) => {
    const dead = createRedis(url, silentLogger, { name: 'dead' });
    const queue = createSubmissionQueue(dead, { timeoutMs: 500 });
    const started = Date.now();
    await expect(queue.deliver(ID)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2000);
    dead.disconnect();
    await queue.close().catch(() => {});
  });
});
