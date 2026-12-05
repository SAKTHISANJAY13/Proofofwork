/** A consumer that is not taking jobs must not say it is (redis-test, :6380). */
import { randomBytes } from 'node:crypto';
import pino from 'pino';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { connect, createRedisRelay, ready } from '../test/redis.js';
import { createQueueConsumers } from './index.js';

beforeAll(async () => {
  const redis = connect();
  await ready(redis);
  await redis.flushdb();
  redis.disconnect();
});

describe('consumer states', () => {
  it('is ok while consuming, stopped while Redis is away and after stopping', async () => {
    const relay = await createRedisRelay();
    const consumers = createQueueConsumers({
      roles: ['jobs', 'execution'],
      env: {
        NODE_ENV: 'test',
        EMAIL_TRANSPORT: 'console',
        EMAIL_FROM: 'ProofWork <no-reply@proofwork.local>',
        REDIS_URL: relay.url,
        APP_BASE_URL: 'http://localhost:5173',
        JOB_PAYLOAD_KEY: randomBytes(32).toString('base64'),
      },
      logger: pino({ level: 'silent' }),
    });
    expect(consumers.capabilities()).toEqual({ email: 'stopped', evaluation: 'stopped' });
    await consumers.start();
    const email = () => consumers.capabilities().email;
    await vi.waitFor(() => expect(email()).toBe('ok'), { timeout: 5_000 });
    // No sandbox: the execution role takes nothing.
    expect(consumers.capabilities().evaluation).toBe('stopped');

    await relay.cut();
    await vi.waitFor(() => expect(email()).toBe('stopped'), { timeout: 5_000 });
    await relay.restore();
    await vi.waitFor(() => expect(email()).toBe('ok'), { timeout: 15_000 });

    await consumers.stop();
    expect(email()).toBe('stopped');
    await relay.close();
  });
});
