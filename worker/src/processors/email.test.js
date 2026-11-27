import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { seal } from '@proofwork/shared/crypto';
import { createEmailProcessor } from './email.js';

const jobKey = randomBytes(32);
const env = { APP_BASE_URL: 'http://localhost:5173' };
const logger = pino({ level: 'silent' });
const userId = '0123456789abcdef01234567';
const user = { _id: userId, email: 'ada@example.com', fullName: 'Ada' };

/** Minimal Redis stand-in implementing multi().incr().pexpire().exec(). */
function fakeRedis() {
  const counts = new Map();
  return {
    multi() {
      let key;
      const chain = {
        incr: (k) => ((key = k), chain),
        pexpire: () => chain,
        exec: async () => {
          counts.set(key, (counts.get(key) ?? 0) + 1);
          return [
            [null, counts.get(key)],
            [null, 1],
          ];
        },
      };
      return chain;
    },
  };
}

function setup({ findUser = async () => user } = {}) {
  const sent = [];
  const processor = createEmailProcessor({
    env,
    logger,
    jobKey,
    redis: fakeRedis(),
    findUser,
    transport: { send: async (msg) => sent.push(msg) },
  });
  return { processor, sent };
}

describe('email processor', () => {
  it('decrypts the token and builds a link with the token in the URL fragment', async () => {
    const { processor, sent } = setup();
    const token = 'raw-verification-token-abcdefghij';
    const result = await processor({
      id: '1',
      data: { template: 'VERIFY_EMAIL', userId, sealedToken: seal(jobKey, token) },
    });
    expect(result).toEqual({ status: 'sent' });
    expect(sent[0].to).toBe('ada@example.com');
    expect(sent[0].text).toContain(`http://localhost:5173/verify-email#token=${token}`);
    expect(sent[0].text).not.toContain('?token=');
  });

  it('ACCOUNT_EXISTS is neutral and carries no token', async () => {
    const { processor, sent } = setup();
    await processor({ id: '2', data: { template: 'ACCOUNT_EXISTS', userId } });
    expect(sent[0].text).toMatch(/already have an account/);
    expect(sent[0].text).toContain('/forgot-password');
  });

  it('D-06 drops the job when the recipient no longer exists (deleted account)', async () => {
    const { processor, sent } = setup({ findUser: async () => null });
    const result = await processor({ id: '3', data: { template: 'PASSWORD_CHANGED', userId } });
    expect(result).toEqual({ status: 'dropped', reason: 'user_not_found' });
    expect(sent).toHaveLength(0);
  });

  it('I-04 caps each recipient at 5 emails per hour', async () => {
    const { processor, sent } = setup();
    const results = [];
    for (let i = 0; i < 6; i += 1) {
      results.push(
        await processor({ id: `c${i}`, data: { template: 'PASSWORD_CHANGED', userId } }),
      );
    }
    expect(sent).toHaveLength(5);
    expect(results.at(-1)).toEqual({ status: 'dropped', reason: 'recipient_cap' });
  });

  it('rejects tampered sealed tokens and invalid payloads', async () => {
    const { processor } = setup();
    const sealed = Buffer.from(seal(jobKey, 'token-value-xxxxxxxxxxxx'), 'base64url');
    sealed[sealed.length - 1] ^= 1;
    await expect(
      processor({
        id: '4',
        data: { template: 'RESET_PASSWORD', userId, sealedToken: sealed.toString('base64url') },
      }),
    ).rejects.toThrow();
    await expect(
      processor({ id: '5', data: { template: 'RESET_PASSWORD', userId } }),
    ).rejects.toThrow();
    await expect(
      processor({ id: '6', data: { template: 'PASSWORD_CHANGED', userId, email: 'x@y.z' } }),
    ).rejects.toThrow();
  });

  it('never logs job data', async () => {
    const lines = [];
    const spyLogger = pino({ level: 'trace' }, { write: (l) => lines.push(l) });
    const sent = [];
    const processor = createEmailProcessor({
      env,
      logger: spyLogger,
      jobKey,
      redis: fakeRedis(),
      findUser: async () => user,
      transport: { send: async (m) => sent.push(m) },
    });
    const token = 'secret-reset-token-abcdefghijklmnop';
    await processor({
      id: '7',
      data: { template: 'RESET_PASSWORD', userId, sealedToken: seal(jobKey, token) },
    });
    const logs = lines.join('');
    expect(logs).not.toContain(token);
    expect(logs).not.toContain('ada@example.com');
    expect(vi.isMockFunction(processor)).toBe(false);
  });
});
