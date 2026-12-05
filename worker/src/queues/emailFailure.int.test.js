/** A transport that fails marks email, and only email, as failing (redis-test). */
import { randomBytes } from 'node:crypto';
import { Queue } from 'bullmq';
import mongoose from 'mongoose';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { User } from '@proofwork/shared/models';
import { EMAIL_JOB_OPTIONS, EMAIL_TEMPLATES, QUEUES } from '@proofwork/shared/queues';
import { EmailTransportError } from '../email/transport.js';
import { connect, ready, REDIS_URL } from '../test/redis.js';
import { createQueueConsumers } from './index.js';

let redis;
beforeAll(async () => {
  redis = connect();
  await ready(redis);
  await redis.flushdb();
  await mongoose.connect(inject('mongoUri'), {
    dbName: `w_mail_${randomBytes(4).toString('hex')}`,
  });
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  redis.disconnect();
});

describe('a failing email transport', () => {
  it('shows as failing without touching evaluation, and keeps the job to retry', async () => {
    const user = await User.create({
      email: 'fail@example.test',
      passwordHash: 'x',
      fullName: 'Fail Test',
      role: 'STUDENT',
    });
    const consumers = createQueueConsumers({
      roles: ['jobs', 'execution'],
      env: {
        NODE_ENV: 'test',
        EMAIL_TRANSPORT: 'console',
        REDIS_URL,
        APP_BASE_URL: 'http://localhost:5173',
        JOB_PAYLOAD_KEY: randomBytes(32).toString('base64'),
      },
      logger: pino({ level: 'silent' }),
      evaluate: async () => {},
      transport: {
        send: async () => {
          throw new EmailTransportError('UNAVAILABLE');
        },
      },
    });
    await consumers.start();
    const queue = new Queue(QUEUES.EMAIL, { connection: redis });
    await queue.add(
      'send',
      { template: EMAIL_TEMPLATES.PASSWORD_CHANGED, userId: String(user._id) },
      EMAIL_JOB_OPTIONS,
    );
    await vi.waitFor(
      async () => {
        expect(consumers.capabilities()).toEqual({ email: 'failing', evaluation: 'ok' });
        expect(await queue.getDelayedCount()).toBe(1);
      },
      { timeout: 10_000 },
    );
    await consumers.stop();
    await queue.close();
  });
});
