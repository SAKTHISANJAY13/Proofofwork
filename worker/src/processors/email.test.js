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
      let step;
      const chain = {
        incr: (k) => ((key = k), (step = 1), chain),
        decr: (k) => ((key = k), (step = -1), chain),
        pexpire: () => chain,
        exec: async () => {
          counts.set(key, (counts.get(key) ?? 0) + step);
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

function setup({ findUser = async () => user, findOrganization, findInvite, clock } = {}) {
  const findToken = async () => true;
  const sent = [];
  const processor = createEmailProcessor({
    env,
    logger,
    jobKey,
    redis: fakeRedis(),
    findUser,
    findOrganization,
    findInvite,
    findToken,
    clock,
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

  describe('a deleted account gets no account email', () => {
    const jobs = [
      ['VERIFY_EMAIL', true],
      ['RESET_PASSWORD', true],
      ['ACCOUNT_EXISTS', false],
      ['PASSWORD_CHANGED', false],
    ].map(([template, hasToken]) => [
      template,
      { template, userId, ...(hasToken && { sealedToken: seal(jobKey, 'a-token-value') }) },
    ]);

    it.each(jobs)('%s is dropped', async (_template, data) => {
      const { processor, sent } = setup({ findUser: async () => null });
      await expect(processor({ id: 'gone', data })).resolves.toEqual({
        status: 'dropped',
        reason: 'user_not_found',
      });
      expect(sent).toHaveLength(0);
    });

    it.each(jobs)('%s is dropped on a retry after the account goes', async (_template, data) => {
      let account = user;
      const sent = [];
      const processor = createEmailProcessor({
        env,
        logger,
        jobKey,
        redis: fakeRedis(),
        findUser: async () => account,
        findToken: async () => true,
        transport: {
          // The first attempt fails in delivery, so the queue will run the job again.
          send: async (message) => {
            if (account) {
              account = null;
              throw new Error('mail server unavailable');
            }
            sent.push(message);
          },
        },
      });
      await expect(processor({ id: 'retry', data })).rejects.toThrow(
        'Email could not be sent (Error)',
      );
      await expect(processor({ id: 'retry', data })).resolves.toMatchObject({ status: 'dropped' });
      expect(sent).toHaveLength(0);
    });

    it('a job for the old account is dropped even after the address registers again', async () => {
      const newUserId = 'fedcba9876543210fedcba98';
      const { processor, sent } = setup({
        findUser: async (id) => (id === newUserId ? { ...user, _id: newUserId } : null),
      });
      await processor({ id: 'old', data: { template: 'PASSWORD_CHANGED', userId } });
      expect(sent).toHaveLength(0);
      await processor({
        id: 'new',
        data: { template: 'PASSWORD_CHANGED', userId: newUserId },
      });
      expect(sent).toHaveLength(1);
    });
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

  describe('organization notices', () => {
    const orgId = 'abcdefabcdefabcdefabcdef';
    const orgIn = (status) => async () => ({ name: 'Acme Labs', status });

    it.each([
      ['ORG_APPROVED', 'ACTIVE', /has been approved/],
      ['ORG_REJECTED', 'REJECTED', /couldn't approve Acme Labs/],
    ])('%s names the organization and links to the employer page', async (template, status, re) => {
      const { processor, sent } = setup({ findOrganization: orgIn(status) });
      await expect(processor({ id: 'o1', data: { template, userId, orgId } })).resolves.toEqual({
        status: 'sent',
      });
      expect(sent[0].to).toBe('ada@example.com');
      expect(sent[0].text).toContain('Acme Labs');
      expect(sent[0].text).toMatch(re);
      expect(sent[0].text).toContain('http://localhost:5173/employer');
    });

    it.each([
      ['ORG_APPROVED', 'SUSPENDED'],
      ['ORG_REJECTED', 'PENDING'],
    ])('drops %s once the organization is %s', async (template, status) => {
      const { processor, sent } = setup({ findOrganization: orgIn(status) });
      await expect(processor({ id: 'o2', data: { template, userId, orgId } })).resolves.toEqual({
        status: 'dropped',
        reason: 'organization_changed',
      });
      expect(sent).toHaveLength(0);
    });

    it('drops the job when the organization no longer exists', async () => {
      const { processor, sent } = setup({ findOrganization: async () => null });
      const result = await processor({
        id: 'o3',
        data: { template: 'ORG_APPROVED', userId, orgId },
      });
      expect(result).toEqual({ status: 'dropped', reason: 'organization_changed' });
      expect(sent).toHaveLength(0);
    });
  });

  describe('invitations', () => {
    const inviteId = '111111111111111111111111';
    const orgId = 'abcdefabcdefabcdefabcdef';
    const token = 'raw-invitation-token-abcdefghij';
    const now = new Date('2026-06-01T12:00:00Z');
    const pending = {
      orgId,
      email: 'invitee@example.com',
      role: 'RECRUITER',
      status: 'PENDING',
      expiresAt: new Date('2026-06-08T12:00:00Z'),
    };
    const job = () => ({
      id: 'inv',
      data: { template: 'ORG_INVITE', inviteId, sealedToken: seal(jobKey, token) },
    });
    const setupInvite = ({
      invite = pending,
      org = { name: 'Acme Labs', status: 'ACTIVE' },
    } = {}) =>
      setup({
        findInvite: async () => invite,
        findOrganization: async () => org,
        findUser: async () => {
          throw new Error('invitations must not look up a user');
        },
        clock: { now: () => now },
      });

    it('goes to the invited address with the token in the URL fragment', async () => {
      const { processor, sent } = setupInvite();
      await expect(processor(job())).resolves.toEqual({ status: 'sent' });
      expect(sent[0].to).toBe('invitee@example.com');
      expect(sent[0].subject).toContain('Acme Labs');
      expect(sent[0].text).toContain(`http://localhost:5173/invite#token=${token}`);
      expect(sent[0].text).not.toContain('?token=');
      expect(sent[0].text).toContain('as a recruiter');
    });

    it('names the owner role', async () => {
      const { processor, sent } = setupInvite({ invite: { ...pending, role: 'OWNER' } });
      await processor(job());
      expect(sent[0].text).toContain('as an owner');
    });

    it.each([
      ['missing', null],
      ['revoked', { ...pending, status: 'REVOKED' }],
      ['accepted', { ...pending, status: 'ACCEPTED' }],
      ['replaced as expired', { ...pending, status: 'EXPIRED' }],
      ['past its expiry', { ...pending, expiresAt: now }],
    ])('is dropped when the invitation is %s', async (_label, invite) => {
      const { processor, sent } = setupInvite({ invite });
      await expect(processor(job())).resolves.toEqual({
        status: 'dropped',
        reason: 'invite_unusable',
      });
      expect(sent).toHaveLength(0);
    });

    it.each([
      ['deleted', null],
      ['suspended', { name: 'Acme Labs', status: 'SUSPENDED' }],
    ])('is dropped when the organization is %s', async (_label, org) => {
      const { processor, sent } = setupInvite({ org });
      await expect(processor(job())).resolves.toEqual({
        status: 'dropped',
        reason: 'organization_changed',
      });
      expect(sent).toHaveLength(0);
    });

    it('shares the 5-an-hour cap with other mail to the same address', async () => {
      const { processor, sent } = setup({
        findInvite: async () => ({ ...pending, email: 'ada@example.com' }),
        findOrganization: async () => ({ name: 'Acme Labs', status: 'ACTIVE' }),
        clock: { now: () => now },
      });
      for (let i = 0; i < 3; i += 1) {
        await processor({ id: `p${i}`, data: { template: 'PASSWORD_CHANGED', userId } });
      }
      const results = [];
      for (let i = 0; i < 3; i += 1) results.push(await processor(job()));
      expect(sent).toHaveLength(5);
      expect(results.at(-1)).toEqual({ status: 'dropped', reason: 'recipient_cap' });
    });
  });

  /**
   * Known limit (auth-design §6.2): the worker checks, then sends. Something that
   * changes between the two is not seen. These tests state that behaviour.
   */
  describe('a change between the lookup and the send is not seen', () => {
    it('an account deleted after its lookup still receives that one email', async () => {
      let account = user;
      const sent = [];
      const redis = fakeRedis();
      const processor = createEmailProcessor({
        env,
        logger,
        jobKey,
        findUser: async () => account,
        findToken: async () => true,
        redis: {
          // The delivery cap is counted after the lookup: delete the account there.
          multi: () => {
            account = null;
            return redis.multi();
          },
        },
        transport: { send: async (message) => sent.push(message) },
      });
      const data = { template: 'PASSWORD_CHANGED', userId };
      await expect(processor({ id: 'late', data })).resolves.toEqual({ status: 'sent' });
      expect(sent).toHaveLength(1);
      // Any later job, including a retry, is dropped.
      await expect(processor({ id: 'later', data })).resolves.toMatchObject({
        status: 'dropped',
      });
      expect(sent).toHaveLength(1);
    });

    it('an invitation revoked after its lookup is still sent (its link no longer works)', async () => {
      const invite = {
        orgId: 'abcdefabcdefabcdefabcdef',
        email: 'invitee@example.com',
        role: 'RECRUITER',
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 60_000),
      };
      const { processor, sent } = setup({
        findInvite: async () => ({ ...invite }),
        findOrganization: async () => {
          invite.status = 'REVOKED'; // revoked once the invitation has been read
          return { name: 'Acme Labs', status: 'ACTIVE' };
        },
      });
      const data = {
        template: 'ORG_INVITE',
        inviteId: '111111111111111111111111',
        sealedToken: seal(jobKey, 'a-token-that-will-be-dead-000000'),
      };
      await expect(processor({ id: 'rev', data })).resolves.toEqual({ status: 'sent' });
      expect(sent).toHaveLength(1);
    });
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
      findToken: async () => true,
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
