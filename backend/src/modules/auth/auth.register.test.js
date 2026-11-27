import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthToken, User } from '@proofwork/shared/models';
import { AUTH_LIFETIMES } from '@proofwork/shared/constants';
import {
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

const body = (over = {}) => ({
  email: 'reg@example.com',
  password: STRONG_PASSWORD,
  fullName: 'Reg User',
  role: 'STUDENT',
  ...over,
});
const register = async (ctx, over) =>
  (await createClient(ctx.app).init()).post('/api/auth/register', body(over));
const comparable = (res) => ({
  status: res.status,
  body: res.body,
  cookies: res.headers['set-cookie']?.filter((c) => !c.startsWith('pw_csrf=')) ?? [],
});

describe('register (R-*)', () => {
  it('R-01 new email: 202 generic body, no auth cookies, VERIFY_EMAIL job, unverified user', async () => {
    const ctx = buildTestApp();
    const res = await register(ctx);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ data: { message: 'Check your email to continue.' } });
    expect(res.headers['set-cookie']?.some((c) => /^pw_(at|rt)=/.test(c))).toBeFalsy();
    expect(ctx.emailQueue.jobs.map((j) => j.template)).toEqual(['VERIFY_EMAIL']);
    const user = await User.findOne({ email: 'reg@example.com' }).lean();
    expect(user).toMatchObject({ role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: null });
  });

  it('R-02 existing verified email: identical response, ACCOUNT_EXISTS job, account unchanged', async () => {
    const ctx = buildTestApp();
    const first = await register(ctx);
    const c = await createClient(ctx.app).init();
    await c.post('/api/auth/verify-email', { token: ctx.lastEmailToken('VERIFY_EMAIL') });
    const before = await User.findOne().select('+passwordHash').lean();

    const second = await register(ctx, {
      fullName: 'Attacker',
      password: 'a different long passphrase',
      role: 'EMPLOYER',
    });
    expect(comparable(second)).toEqual(comparable(first));
    expect(ctx.emailQueue.jobs.at(-1).template).toBe('ACCOUNT_EXISTS');
    const after = await User.findOne().select('+passwordHash').lean();
    expect(after).toMatchObject({
      fullName: 'Reg User',
      role: 'STUDENT',
      passwordHash: before.passwordHash,
    });
  });

  it('R-03 existing unverified email: same response, fresh verify token, old one cancelled', async () => {
    const ctx = buildTestApp();
    await register(ctx);
    const oldToken = ctx.lastEmailToken('VERIFY_EMAIL');
    const res = await register(ctx);
    expect(res.status).toBe(202);
    const newToken = ctx.lastEmailToken('VERIFY_EMAIL');
    expect(newToken).not.toBe(oldToken);
    const c = await createClient(ctx.app).init();
    expect((await c.post('/api/auth/verify-email', { token: oldToken })).status).toBe(400);
    expect((await c.post('/api/auth/verify-email', { token: newToken })).status).toBe(204);
  });

  it('R-04 password length 12–128 characters', async () => {
    const ctx = buildTestApp();
    const r11 = await register(ctx, { email: 'a@example.com', password: 'elevenchars' });
    expect(r11.body.error.code).toBe('WEAK_PASSWORD');
    expect((await register(ctx, { email: 'b@example.com', password: 'twelve chars' })).status).toBe(
      202,
    );
    expect(
      (await register(ctx, { email: 'c@example.com', password: 'p'.repeat(128) })).status,
    ).toBe(202);
    expect(
      (await register(ctx, { email: 'd@example.com', password: 'p'.repeat(129) })).body.error.code,
    ).toBe('WEAK_PASSWORD');
    expect(
      (await register(ctx, { email: 'e@example.com', password: '🔑'.repeat(12) })).status,
    ).toBe(202);
  });

  it('R-05 blocklisted passwords and the email local part are rejected', async () => {
    const ctx = buildTestApp();
    expect((await register(ctx, { password: '1qaz2wsx3edc' })).body.error.code).toBe(
      'WEAK_PASSWORD',
    );
    expect(
      (await register(ctx, { email: 'longlocalpart@example.com', password: 'longlocalpart' })).body
        .error.code,
    ).toBe('WEAK_PASSWORD');
    expect(await User.countDocuments()).toBe(0);
  });

  it('R-06 unknown fields and ADMIN role are rejected', async () => {
    const ctx = buildTestApp();
    expect((await register(ctx, { role: 'ADMIN' })).body.error.code).toBe('VALIDATION_ERROR');
    expect(
      (await register(ctx, { emailVerifiedAt: new Date().toISOString() })).body.error.code,
    ).toBe('VALIDATION_ERROR');
    expect((await register(ctx, { status: 'ACTIVE' })).status).toBe(400);
    expect(await User.countDocuments()).toBe(0);
  });

  it('R-07 rate limit: 6th registration from one IP within an hour → 429 with Retry-After', async () => {
    const ctx = buildTestApp();
    for (let i = 0; i < 5; i += 1)
      expect((await register(ctx, { email: `rl${i}@example.com` })).status).toBe(202);
    const res = await register(ctx, { email: 'rl5@example.com' });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('R-08 per-email limit: 4th attempt for the same email within an hour → 429', async () => {
    const ctx = buildTestApp();
    for (let i = 0; i < 3; i += 1) expect((await register(ctx)).status).toBe(202);
    expect((await register(ctx)).status).toBe(429);
  });

  it('R-09 emails are normalized (case, whitespace) before uniqueness checks', async () => {
    const ctx = buildTestApp();
    await register(ctx, { email: '  Mixed@Example.COM ' });
    await register(ctx, { email: 'mixed@example.com' });
    expect(await User.countDocuments()).toBe(1);
  });

  it('R-10 if the email queue is down, both new and existing emails get the same 503', async () => {
    const ctx = buildTestApp();
    await register(ctx, { email: 'exists@example.com' });
    ctx.emailQueue.failNext = true;
    const a = await register(ctx, { email: 'exists@example.com' });
    ctx.emailQueue.failNext = true;
    const b = await register(ctx, { email: 'brand-new@example.com' });
    expect([a.status, b.status]).toEqual([503, 503]);
    expect(a.body.error.message).toBe(b.body.error.message);
  });
});

describe('email verification (V-*)', () => {
  it('V-01 valid token verifies once; reuse fails', async () => {
    const ctx = buildTestApp();
    await register(ctx);
    const token = ctx.lastEmailToken('VERIFY_EMAIL');
    const c = await createClient(ctx.app).init();
    expect((await c.post('/api/auth/verify-email', { token })).status).toBe(204);
    expect((await User.findOne().lean()).emailVerifiedAt).toBeInstanceOf(Date);
    expect((await c.post('/api/auth/verify-email', { token })).body.error.code).toBe(
      'TOKEN_INVALID',
    );
  });

  it('V-02 expired, unknown and cancelled tokens all give the same TOKEN_INVALID', async () => {
    const ctx = buildTestApp();
    await register(ctx);
    const cancelled = ctx.lastEmailToken('VERIFY_EMAIL');
    await register(ctx); // issues a new token, cancelling the first
    const current = ctx.lastEmailToken('VERIFY_EMAIL');
    const c = await createClient(ctx.app).init();

    const results = [];
    results.push(await c.post('/api/auth/verify-email', { token: 'u'.repeat(43) }));
    results.push(await c.post('/api/auth/verify-email', { token: cancelled }));
    ctx.clock.advance(AUTH_LIFETIMES.VERIFY_EMAIL_TOKEN_MS + 1000);
    results.push(await c.post('/api/auth/verify-email', { token: current }));
    for (const r of results) {
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe('TOKEN_INVALID');
      expect(r.body.error.message).toBe(results[0].body.error.message);
    }
    expect((await User.findOne().lean()).emailVerifiedAt).toBeNull();
  });

  it('V-03 resend: requires login, 409 when already verified, rate limited, cancels old token', async () => {
    const ctx = buildTestApp();
    const unverified = await signUp(ctx, { email: 'v3@example.com', verify: false });
    const first = ctx.lastEmailToken('VERIFY_EMAIL');
    expect((await unverified.post('/api/auth/verify-email/resend')).status).toBe(204);
    expect(ctx.lastEmailToken('VERIFY_EMAIL')).not.toBe(first);
    expect(await AuthToken.countDocuments({ usedAt: null })).toBe(1);
    expect((await unverified.post('/api/auth/verify-email/resend')).status).toBe(204);
    expect((await unverified.post('/api/auth/verify-email/resend')).status).toBe(204);
    expect((await unverified.post('/api/auth/verify-email/resend')).status).toBe(429);

    const verified = await signUp(ctx, { email: 'v3b@example.com' });
    expect((await verified.post('/api/auth/verify-email/resend')).body.error.code).toBe(
      'ALREADY_VERIFIED',
    );

    const anon = await createClient(ctx.app).init();
    expect((await anon.post('/api/auth/verify-email/resend')).status).toBe(401);
  });
});
