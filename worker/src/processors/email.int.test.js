import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import pino from 'pino';
import { EMAIL_JOB_OPTIONS, QUEUES } from '@proofwork/shared/queues';
import { seal } from '@proofwork/shared/crypto';
import { createEmailProcessor } from './email.js';

/**
 * I-01 (worker half): a real BullMQ job through real Redis (the redis-test container
 * on port 6380) is processed and produces an email with a working link, and the job
 * data is removed from Redis afterwards.
 *   docker compose --profile test up -d redis-test
 */
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
const queueName = `${QUEUES.EMAIL}-int-${Date.now()}`;
const conns = [];
const conn = (opts = {}) => {
  const c = new Redis(REDIS_URL, { maxRetriesPerRequest: null, ...opts });
  conns.push(c);
  return c;
};

afterAll(async () => {
  for (const c of conns) c.disconnect();
});

describe('email queue end-to-end (real Redis)', () => {
  it('processes a sealed-token job and leaves no job data behind', async () => {
    const jobKey = randomBytes(32);
    const sent = [];
    const processor = createEmailProcessor({
      env: { APP_BASE_URL: 'http://localhost:5173' },
      logger: pino({ level: 'silent' }),
      jobKey,
      redis: conn(),
      findUser: async () => ({ email: 'int@example.com', fullName: 'Int Test' }),
      transport: { send: async (m) => sent.push(m) },
    });
    const queue = new Queue(queueName, { connection: conn() });
    const events = new QueueEvents(queueName, { connection: conn() });
    const worker = new Worker(queueName, processor, { connection: conn() });
    await events.waitUntilReady();

    const token = 'integration-token-abcdefghijklmnop';
    const job = await queue.add(
      'send',
      {
        template: 'VERIFY_EMAIL',
        userId: '0123456789abcdef01234567',
        sealedToken: seal(jobKey, token),
      },
      EMAIL_JOB_OPTIONS,
    );
    await job.waitUntilFinished(events, 10_000);

    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain(`/verify-email#token=${token}`);
    // removeOnComplete: the job (and its sealed token) is gone from Redis.
    expect(await queue.getJob(job.id)).toBeUndefined();

    await worker.close();
    await events.close();
    await queue.obliterate({ force: true });
    await queue.close();
  });
});
