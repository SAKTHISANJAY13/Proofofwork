import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';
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
      findToken: async () => true,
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

  it('sends an invitation to the invited address and caps it per address', async () => {
    const jobKey = randomBytes(32);
    const sent = [];
    const redis = conn();
    const inviteQueue = `${queueName}-invite`;
    const processor = createEmailProcessor({
      env: { APP_BASE_URL: 'http://localhost:5173' },
      logger: pino({ level: 'silent' }),
      jobKey,
      redis,
      findInvite: async () => ({
        orgId: 'abcdefabcdefabcdefabcdef',
        email: 'invitee@example.com',
        role: 'RECRUITER',
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 60_000),
      }),
      findOrganization: async () => ({ name: 'Acme Labs', status: 'ACTIVE' }),
      transport: { send: async (m) => sent.push(m) },
    });
    const queue = new Queue(inviteQueue, { connection: conn() });
    const events = new QueueEvents(inviteQueue, { connection: conn() });
    const worker = new Worker(inviteQueue, processor, { connection: conn() });
    await events.waitUntilReady();

    const token = 'integration-invite-token-abcdefghij';
    const results = [];
    for (let i = 0; i < 6; i += 1) {
      const job = await queue.add(
        'send',
        {
          template: 'ORG_INVITE',
          inviteId: '111111111111111111111111',
          sealedToken: seal(jobKey, token),
        },
        EMAIL_JOB_OPTIONS,
      );
      results.push(await job.waitUntilFinished(events, 10_000));
    }

    expect(sent).toHaveLength(5);
    expect(sent[0].to).toBe('invitee@example.com');
    expect(sent[0].text).toContain(`/invite#token=${token}`);
    expect(results.at(-1)).toEqual({ status: 'dropped', reason: 'recipient_cap' });
    // The cap's key in Redis does not contain the address.
    const capKeys = await redis.keys('email-cap:*');
    expect(capKeys.length).toBeGreaterThan(0);
    expect(capKeys.join(' ')).not.toContain('invitee');

    await worker.close();
    await events.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await redis.del(...capKeys);
  });
});

describe('email retries and recovery through BullMQ', () => {
  const data = { template: 'PASSWORD_CHANGED', userId: '0123456789abcdef01234567' };

  function build(name, send, record) {
    return createEmailProcessor({
      env: { APP_BASE_URL: 'http://localhost:5173' },
      logger: pino({ level: 'silent' }),
      jobKey: randomBytes(32),
      redis: conn(),
      findUser: async () => ({ email: `${name}@example.com`, fullName: 'Int' }),
      record: async (_template, outcome) => record.push(outcome),
      transport: { send },
    });
  }

  it('retries, then gives up once, keeping no job and no provider text', async () => {
    const name = `${queueName}-fail`;
    const outcomes = [];
    const queue = new Queue(name, { connection: conn() });
    const stored = [];
    const processor = build(
      'gives-up',
      async () => {
        throw new Error('mailbox gives-up@example.com rejected');
      },
      outcomes,
    );
    const worker = new Worker(name, processor, { connection: conn() });
    worker.on('failed', async (job, err) => stored.push(err.message, ...job.stacktrace));
    const job = await queue.add('send', data, {
      ...EMAIL_JOB_OPTIONS,
      attempts: 3,
      backoff: { type: 'fixed', delay: 20 },
    });
    await vi.waitFor(() => expect(outcomes).toEqual(['retried', 'retried', 'failed']), {
      timeout: 10_000,
    });
    await vi.waitFor(async () => expect(await queue.getJob(job.id)).toBeUndefined());
    expect(stored.join('')).not.toContain('gives-up@example.com');
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
  });

  it('hands a job left by a dead worker to another (so delivery is at least once)', async () => {
    const name = `${queueName}-stalled`;
    const options = { lockDuration: 500, stalledInterval: 200 };
    const queue = new Queue(name, { connection: conn() });
    let taken;
    const started = new Promise((resolve) => (taken = resolve));
    const dead = new Worker(name, () => (taken(), new Promise(() => {})), {
      connection: conn(),
      ...options,
    });
    await queue.add('send', data, EMAIL_JOB_OPTIONS);
    await started;
    await dead.close(true); // stops renewing its lock, as a crash would

    const sent = [];
    const next = new Worker(
      name,
      build('stalled', async (message) => sent.push(message), []),
      { connection: conn(), ...options },
    );
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 10_000 });
    await next.close();
    await queue.obliterate({ force: true });
    await queue.close();
  });
});
