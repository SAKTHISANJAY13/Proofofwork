import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthToken, Session, User } from '@proofwork/shared/models';
import { AUTH_LIFETIMES } from '@proofwork/shared/constants';
import {
  OTHER_STRONG_PASSWORD,
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
} from '../../test/helpers.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

/** Log the same user in on a second "device". */
async function secondDevice(ctx, email, password = STRONG_PASSWORD) {
  const c = await createClient(ctx.app).init();
  expect((await c.post('/api/auth/login', { email, password })).status).toBe(200);
  return c;
}

describe('change password (P-01, P-02, Q3)', () => {
  it('P-01 wrong current password → 401, nothing changes', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'p1@example.com' });
    const res = await client.post('/api/auth/change-password', {
      currentPassword: 'not my password!!',
      newPassword: OTHER_STRONG_PASSWORD,
    });
    expect(res.status).toBe(401);
    expect(await Session.countDocuments({ revokedAt: null })).toBe(1);
  });

  it('P-01b weak new password → WEAK_PASSWORD, nothing changes', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'p1b@example.com' });
    const res = await client.post('/api/auth/change-password', {
      currentPassword: STRONG_PASSWORD,
      newPassword: 'short',
    });
    expect(res.body.error.code).toBe('WEAK_PASSWORD');
    expect(await Session.countDocuments({ revokedAt: null })).toBe(1);
  });

  it('P-02 revokes EVERY session (incl. current), issues a fresh one to this device', async () => {
    const ctx = buildTestApp();
    const laptop = await signUp(ctx, { email: 'p2@example.com' });
    const phone = await secondDevice(ctx, 'p2@example.com');
    const laptopOldSession = (await laptop.get('/api/auth/me')).status;
    expect(laptopOldSession).toBe(200);
    const oldAccess = laptop.cookie('pw_at');

    const res = await laptop.post('/api/auth/change-password', {
      currentPassword: STRONG_PASSWORD,
      newPassword: OTHER_STRONG_PASSWORD,
    });
    expect(res.status).toBe(200);

    // Both previous sessions revoked; exactly one live session (the new one).
    expect(await Session.countDocuments({ revokeReason: 'PASSWORD_CHANGED' })).toBe(2);
    expect(await Session.countDocuments({ revokedAt: null })).toBe(1);
    // This device continues with the new session…
    expect(laptop.cookie('pw_at')).not.toBe(oldAccess);
    expect((await laptop.get('/api/auth/me')).status).toBe(200);
    // …the other device is signed out immediately.
    expect((await phone.get('/api/auth/me')).status).toBe(401);
    expect((await phone.post('/api/auth/refresh')).status).toBe(401);
    // A stolen copy of the old access cookie is useless.
    const stale = createClient(ctx.app);
    stale.setCookie('pw_at', oldAccess, '/api');
    expect((await stale.get('/api/auth/me')).status).toBe(401);

    // New password works, old doesn't; a notice email was queued.
    expect(
      (
        await (
          await createClient(ctx.app).init()
        ).post('/api/auth/login', { email: 'p2@example.com', password: STRONG_PASSWORD })
      ).status,
    ).toBe(401);
    await secondDevice(ctx, 'p2@example.com', OTHER_STRONG_PASSWORD);
    expect(ctx.emailQueue.jobs.at(-1).template).toBe('PASSWORD_CHANGED');
    expect((await User.findOne().lean()).passwordChangedAt).toBeInstanceOf(Date);
  });

  it('P-02b is rate limited (5 per 15 minutes per user)', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'p2b@example.com' });
    for (let i = 0; i < 5; i += 1) {
      await client.post('/api/auth/change-password', {
        currentPassword: 'wrong wrong wrong',
        newPassword: OTHER_STRONG_PASSWORD,
      });
    }
    const res = await client.post('/api/auth/change-password', {
      currentPassword: STRONG_PASSWORD,
      newPassword: OTHER_STRONG_PASSWORD,
    });
    expect(res.status).toBe(429);
  });
});

describe('forgot / reset password (P-03, P-04)', () => {
  it('P-03 known and unknown emails get identical 204s; only the known one gets an email', async () => {
    const ctx = buildTestApp();
    await signUp(ctx, { email: 'p3@example.com' });
    const before = ctx.emailQueue.jobs.length;
    const c = await createClient(ctx.app).init();
    const known = await c.post('/api/auth/forgot-password', { email: 'p3@example.com' });
    const unknown = await c.post('/api/auth/forgot-password', { email: 'ghost@example.com' });
    expect([known.status, unknown.status]).toEqual([204, 204]);
    expect(known.body).toEqual(unknown.body);
    expect(ctx.emailQueue.jobs.slice(before).map((j) => j.template)).toEqual(['RESET_PASSWORD']);
  });

  it('P-03b a queue failure does not reveal that the email exists', async () => {
    const ctx = buildTestApp();
    await signUp(ctx, { email: 'p3b@example.com' });
    ctx.emailQueue.failNext = true;
    const c = await createClient(ctx.app).init();
    expect((await c.post('/api/auth/forgot-password', { email: 'p3b@example.com' })).status).toBe(
      204,
    );
  });

  it('P-04 reset: new password, all sessions revoked, email verified, single use, no auto-login', async () => {
    const ctx = buildTestApp();
    const device = await signUp(ctx, { email: 'p4@example.com', verify: false });
    const c = await createClient(ctx.app).init();
    await c.post('/api/auth/forgot-password', { email: 'p4@example.com' });
    await c.post('/api/auth/forgot-password', { email: 'p4@example.com' });
    const token = ctx.lastEmailToken('RESET_PASSWORD');

    const res = await c.post('/api/auth/reset-password', {
      token,
      newPassword: OTHER_STRONG_PASSWORD,
    });
    expect(res.status).toBe(204);
    expect(res.headers['set-cookie']?.some((x) => /^pw_(at|rt)=/.test(x))).toBeFalsy(); // decision A
    expect((await device.get('/api/auth/me')).status).toBe(401);
    expect(await Session.countDocuments({ revokeReason: 'PASSWORD_RESET' })).toBe(1);
    const user = await User.findOne().lean();
    expect(user.emailVerifiedAt).toBeInstanceOf(Date); // using the link proves inbox ownership
    expect(await AuthToken.countDocuments({ purpose: 'RESET_PASSWORD', usedAt: null })).toBe(0);

    expect(
      (await c.post('/api/auth/reset-password', { token, newPassword: 'yet another passphrase' }))
        .body.error.code,
    ).toBe('TOKEN_INVALID');
    expect(
      (
        await c.post('/api/auth/login', {
          email: 'p4@example.com',
          password: OTHER_STRONG_PASSWORD,
        })
      ).status,
    ).toBe(200);
    expect(ctx.emailQueue.jobs.at(-1).template).toBe('PASSWORD_CHANGED');
  });

  it('P-04b reset tokens expire after 30 minutes', async () => {
    const ctx = buildTestApp();
    await signUp(ctx, { email: 'p4b@example.com' });
    const c = await createClient(ctx.app).init();
    await c.post('/api/auth/forgot-password', { email: 'p4b@example.com' });
    const token = ctx.lastEmailToken('RESET_PASSWORD');
    ctx.clock.advance(AUTH_LIFETIMES.RESET_PASSWORD_TOKEN_MS + 1000);
    expect(
      (await c.post('/api/auth/reset-password', { token, newPassword: OTHER_STRONG_PASSWORD })).body
        .error.code,
    ).toBe('TOKEN_INVALID');
  });

  it('P-04c a weak new password does not consume the token', async () => {
    const ctx = buildTestApp();
    await signUp(ctx, { email: 'p4c@example.com' });
    const c = await createClient(ctx.app).init();
    await c.post('/api/auth/forgot-password', { email: 'p4c@example.com' });
    const token = ctx.lastEmailToken('RESET_PASSWORD');
    expect(
      (await c.post('/api/auth/reset-password', { token, newPassword: 'short' })).body.error.code,
    ).toBe('WEAK_PASSWORD');
    expect(
      (await c.post('/api/auth/reset-password', { token, newPassword: OTHER_STRONG_PASSWORD }))
        .status,
    ).toBe(204);
  });

  it('P-04d an older reset link stops working once a newer one is issued', async () => {
    const ctx = buildTestApp();
    await signUp(ctx, { email: 'p4d@example.com' });
    const c = await createClient(ctx.app).init();
    await c.post('/api/auth/forgot-password', { email: 'p4d@example.com' });
    const first = ctx.lastEmailToken('RESET_PASSWORD');
    await c.post('/api/auth/forgot-password', { email: 'p4d@example.com' });
    expect(
      (
        await c.post('/api/auth/reset-password', {
          token: first,
          newPassword: OTHER_STRONG_PASSWORD,
        })
      ).status,
    ).toBe(400);
  });

  it('P-05 suspended accounts receive no reset email', async () => {
    const ctx = buildTestApp();
    await signUp(ctx, { email: 'p5@example.com' });
    await User.updateOne({}, { status: 'SUSPENDED' });
    const before = ctx.emailQueue.jobs.length;
    const c = await createClient(ctx.app).init();
    expect((await c.post('/api/auth/forgot-password', { email: 'p5@example.com' })).status).toBe(
      204,
    );
    expect(ctx.emailQueue.jobs.length).toBe(before);
  });
});
