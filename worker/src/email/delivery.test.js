/** What the email path promises: stale links aren't sent, failures are safe and counted. */
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import pino from 'pino';
import { UnrecoverableError } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { AuthToken, EmailStat } from '@proofwork/shared/models';
import { seal, sha256 } from '@proofwork/shared/crypto';
import { safeError } from '@proofwork/shared/logging';
import { createEmailProcessor } from '../processors/email.js';
import { createEmailRecorder } from './stats.js';
import { EmailTransportError, createTransport } from './transport.js';

const jobKey = randomBytes(32);
const userId = '0123456789abcdef01234567';
const ADDRESS = 'zqrecipient@example.test';
const TOKEN = 'zqRESETTOKENzq-abcdefghijklmnop';

beforeAll(async () => {
  await mongoose.connect(inject('mongoUri'), { dbName: `email_${Date.now()}` });
  await Promise.all([AuthToken.syncIndexes(), EmailStat.syncIndexes()]);
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
beforeEach(() =>
  Promise.all([AuthToken.collection.deleteMany({}), EmailStat.collection.deleteMany({})]),
);

/** Just enough Redis for the per-recipient cap. */
function capRedis() {
  const counts = new Map();
  return {
    counts,
    multi() {
      let step = 0;
      let key;
      const chain = {
        incr: (k) => ((key = k), (step = 1), chain),
        decr: (k) => ((key = k), (step = -1), chain),
        pexpire: () => chain,
        exec: async () => {
          counts.set(key, (counts.get(key) ?? 0) + step);
          return [[null, counts.get(key)]];
        },
      };
      return chain;
    },
  };
}

function setup({ send = async () => {}, ...options } = {}) {
  const lines = [];
  const sent = [];
  const redis = capRedis();
  const logger = pino(
    { level: 'trace', serializers: { err: safeError } },
    {
      write: (line) => lines.push(line),
    },
  );
  const processor = createEmailProcessor({
    env: { APP_BASE_URL: 'http://localhost:5173' },
    logger,
    jobKey,
    redis,
    findUser: async () => ({ email: ADDRESS, fullName: 'Zq' }),
    record: createEmailRecorder({ logger }),
    transport: {
      send: async (message) => {
        await send(message);
        sent.push(message);
      },
    },
    ...options,
  });
  return { processor, sent, redis, logs: () => lines.join('') };
}

const job = (over = {}) => ({
  id: '1',
  timestamp: 1000,
  attemptsMade: 0,
  opts: { attempts: 3 },
  data: { template: 'RESET_PASSWORD', userId, sealedToken: seal(jobKey, TOKEN) },
  ...over,
});
const storeToken = (over = {}) =>
  AuthToken.create({
    userId,
    purpose: 'RESET_PASSWORD',
    tokenHash: sha256(TOKEN),
    expiresAt: new Date(Date.now() + 60_000),
    ...over,
  });
const totals = async () => {
  const [row] = await EmailStat.find({}, { _id: 0, day: 0 }).lean();
  return row;
};

describe('a link is sent only while it still works', () => {
  it('sends it while the stored token is unused and unexpired', async () => {
    await storeToken();
    const { processor, sent } = setup();
    await expect(processor(job())).resolves.toEqual({ status: 'sent' });
    expect(sent).toHaveLength(1);
    expect(await totals()).toMatchObject({ template: 'RESET_PASSWORD', accepted: 1 });
  });

  it.each([
    ['used or replaced', { usedAt: new Date() }],
    ['expired', { expiresAt: new Date(Date.now() - 1000) }],
    ['for another purpose', { purpose: 'VERIFY_EMAIL' }],
    ['for another account', { userId: 'fedcba9876543210fedcba98' }],
    ['gone', null],
  ])('drops it when the token is %s', async (_name, token) => {
    if (token) await storeToken(token);
    const { processor, sent, redis } = setup();
    await expect(processor(job())).resolves.toEqual({
      status: 'dropped',
      reason: 'token_unusable',
    });
    expect(sent).toHaveLength(0);
    expect(redis.counts.size).toBe(0);
    expect(await totals()).toMatchObject({ dropped: 1, accepted: 0 });
  });
});

describe('a transport that fails', () => {
  const providerSays = async () => {
    throw new Error(`550 mailbox ${ADDRESS} rejected for link ${TOKEN}`);
  };

  it('keeps the provider’s words and the token out of the job, logs and counts', async () => {
    await storeToken();
    const { processor, logs } = setup({ send: providerSays });
    const err = await processor(job()).catch((e) => e);
    // BullMQ stores both of these with a job that waits to be retried.
    for (const stored of [err.message, err.stack, logs()]) {
      expect(stored).not.toContain(ADDRESS);
      expect(stored).not.toContain(TOKEN);
    }
    expect(err.message).toBe('Email could not be sent (Error)');
    expect(err).not.toBeInstanceOf(UnrecoverableError);
    expect(await totals()).toMatchObject({ retried: 1, failed: 0 });
  });

  it('counts the last attempt as given up', async () => {
    await storeToken();
    const { processor, logs } = setup({ send: providerSays });
    await expect(processor(job({ attemptsMade: 2 }))).rejects.toThrow();
    expect(logs()).toContain('Email permanently failed');
    expect(await totals()).toMatchObject({ failed: 1, retried: 0 });
  });

  it('does not retry what can’t succeed', async () => {
    await storeToken();
    const { processor } = setup({
      send: async () => {
        throw new EmailTransportError('REJECTED', { permanent: true });
      },
    });
    await expect(processor(job())).rejects.toBeInstanceOf(UnrecoverableError);
    expect(await totals()).toMatchObject({ failed: 1 });
  });

  it('gives up on a transport that never answers', async () => {
    await storeToken();
    let signal;
    const { processor } = setup({
      sendTimeoutMs: 20,
      send: (message) => ((signal = message.signal), new Promise(() => {})),
    });
    await expect(processor(job())).rejects.toThrow('TIMEOUT');
    expect(signal.aborted).toBe(true);
  });

  it('does not let failed attempts use up the recipient’s hourly cap', async () => {
    await storeToken();
    let down = true;
    const { processor, sent, redis } = setup({
      send: async () => {
        if (down) throw new Error('outage');
      },
    });
    for (let i = 0; i < 8; i += 1) await processor(job()).catch(() => {});
    expect([...redis.counts.values()]).toEqual([0]);
    down = false;
    await expect(processor(job())).resolves.toEqual({ status: 'sent' });
    expect(sent).toHaveLength(1);
  });

  it('gives every attempt of one email the same idempotency key', async () => {
    await storeToken();
    const { processor, sent } = setup();
    await processor(job());
    await processor(job({ attemptsMade: 1 }));
    await processor(job({ id: '2' }));
    const [first, again, other] = sent.map((m) => m.idempotencyKey);
    expect(again).toBe(first);
    expect(other).not.toBe(first);
  });

  it('never retries a job it can’t read', async () => {
    const { processor } = setup();
    const sealedToken = seal(randomBytes(32), TOKEN);
    await expect(
      processor(job({ data: { template: 'RESET_PASSWORD', userId, sealedToken } })),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});

describe('delivery counts', () => {
  it('add up under concurrency and hold nothing about the recipient', async () => {
    const record = createEmailRecorder({ logger: pino({ level: 'silent' }) });
    await Promise.all(Array.from({ length: 20 }, () => record('VERIFY_EMAIL', 'accepted')));
    const rows = await EmailStat.find().lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].accepted).toBe(20);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['_id', 'accepted', 'day', 'dropped', 'failed', 'retried', 'template'].sort(),
    );
  });

  it('count only the known templates, and never log an unknown one', async () => {
    const lines = [];
    const logger = pino({ level: 'trace' }, { write: (line) => lines.push(line) });
    await createEmailRecorder({ logger })(ADDRESS, 'accepted');
    expect(await EmailStat.countDocuments()).toBe(0);
    expect(lines.join('')).toContain('unknown template');
    expect(lines.join('')).not.toContain(ADDRESS);
    await expect(
      EmailStat.create({ day: '2026-01-01', template: 'SOMETHING_ELSE' }),
    ).rejects.toMatchObject({ name: 'ValidationError' });
  });

  it('never fail a job when they can’t be written', async () => {
    const record = createEmailRecorder({
      logger: pino({ level: 'silent' }),
      clock: { now: () => new Date(Number.NaN) },
    });
    await expect(record('VERIFY_EMAIL', 'accepted')).resolves.toBeUndefined();
  });
});

describe('choosing a transport', () => {
  it('uses the console outside production', async () => {
    const written = [];
    const transport = createTransport(
      { NODE_ENV: 'development', EMAIL_TRANSPORT: 'console', EMAIL_FROM: 'a@b.test' },
      { write: (text) => written.push(text) },
    );
    await transport.send({ to: ADDRESS, subject: 's', text: 'body' });
    expect(written.join('')).toContain(ADDRESS);
  });

  it.each([
    ['console in production', { NODE_ENV: 'production', EMAIL_TRANSPORT: 'console' }],
    ['an unknown one', { NODE_ENV: 'development', EMAIL_TRANSPORT: 'smtp' }],
    ['none', { NODE_ENV: 'production' }],
  ])('refuses %s instead of falling back', (_name, env) => {
    expect(() => createTransport(env)).toThrow(/transport/);
  });
});
