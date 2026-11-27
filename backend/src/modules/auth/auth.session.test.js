import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { RefreshToken, Session, User } from '@proofwork/shared/models';
import { AUTH_LIFETIMES } from '@proofwork/shared/constants';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
  testEnv,
} from '../../test/helpers.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const DAY = 24 * 60 * 60 * 1000;
const setCookieFor = (res, name) =>
  (res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`));

describe('login (L-*)', () => {
  it('L-01 sets the three cookies with the right flags and creates session records', async () => {
    const ctx = buildTestApp();
    const client = await createClient(ctx.app).init();
    await client.post('/api/auth/register', {
      email: 'l1@example.com',
      password: STRONG_PASSWORD,
      fullName: 'L One',
      role: 'STUDENT',
    });
    const res = await client.post('/api/auth/login', {
      email: 'l1@example.com',
      password: STRONG_PASSWORD,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({
      email: 'l1@example.com',
      role: 'STUDENT',
      emailVerified: false,
    });

    const at = setCookieFor(res, 'pw_at');
    const rt = setCookieFor(res, 'pw_rt');
    const csrf = setCookieFor(res, 'pw_csrf');
    expect(at).toMatch(/Path=\/api;/);
    expect(at).toMatch(/HttpOnly/);
    expect(at).toMatch(/SameSite=Lax/);
    expect(rt).toMatch(/Path=\/api\/auth;/);
    expect(rt).toMatch(/HttpOnly/);
    expect(rt).toMatch(/SameSite=Strict/);
    expect(csrf).not.toMatch(/HttpOnly/);
    for (const c of [at, rt, csrf]) expect(c).not.toMatch(/Secure/); // COOKIE_SECURE=false locally

    expect(await Session.countDocuments()).toBe(1);
    expect(await RefreshToken.countDocuments({ generation: 0 })).toBe(1);
    // Raw refresh token is never stored, only its hash
    const stored = await RefreshToken.findOne().lean();
    expect(stored.tokenHash).not.toBe(client.cookie('pw_rt'));
  });

  it('L-01b marks cookies Secure when COOKIE_SECURE=true (production)', async () => {
    const ctx = buildTestApp({ env: testEnv({ COOKIE_SECURE: 'true' }) });
    const client = await signUp(ctx, { email: 'secure@example.com' });
    const res = await client.post('/api/auth/refresh');
    for (const name of ['pw_at', 'pw_rt']) expect(setCookieFor(res, name)).toMatch(/Secure/);
  });

  it('L-02 unknown email and wrong password give identical responses', async () => {
    const ctx = buildTestApp();
    await signUp(ctx, { email: 'l2@example.com' });
    const client = await createClient(ctx.app).init();
    const unknown = await client.post('/api/auth/login', {
      email: 'nobody@example.com',
      password: STRONG_PASSWORD,
    });
    const wrong = await client.post('/api/auth/login', {
      email: 'l2@example.com',
      password: 'wrong password here',
    });
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    const strip = ({ requestId: _r, ...rest }) => rest;
    expect(strip(unknown.body.error)).toEqual(strip(wrong.body.error));
    expect(unknown.headers['set-cookie']?.some((c) => c.startsWith('pw_at='))).toBeFalsy();
  });

  it('L-03 suspended user: correct password → 403, wrong password → 401', async () => {
    const ctx = buildTestApp();
    await signUp(ctx, { email: 'l3@example.com' });
    await User.updateOne({ email: 'l3@example.com' }, { status: 'SUSPENDED' });
    const client = await createClient(ctx.app).init();
    expect(
      (await client.post('/api/auth/login', { email: 'l3@example.com', password: STRONG_PASSWORD }))
        .body.error.code,
    ).toBe('ACCOUNT_SUSPENDED');
    expect(
      (
        await client.post('/api/auth/login', {
          email: 'l3@example.com',
          password: 'wrong password here',
        })
      ).status,
    ).toBe(401);
  });

  it('L-03b suspension takes effect on the next request of an existing session', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'l3b@example.com' });
    expect((await client.get('/api/auth/me')).status).toBe(200);
    await User.updateOne({ email: 'l3b@example.com' }, { status: 'SUSPENDED' });
    expect((await client.get('/api/auth/me')).body.error.code).toBe('ACCOUNT_SUSPENDED');
  });

  it('L-04 unverified users can log in and /me reports emailVerified=false', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'l4@example.com', verify: false });
    const me = await client.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data).toEqual({
      user: expect.objectContaining({ email: 'l4@example.com', emailVerified: false }),
      profile: null,
      org: null,
    });
  });

  it('L-05 rejects expired, tampered and alg:none access tokens', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'l5@example.com' });
    const original = client.cookie('pw_at');

    ctx.clock.advance(AUTH_LIFETIMES.ACCESS_TOKEN_MS + 1000);
    expect((await client.get('/api/auth/me')).body.error.code).toBe('TOKEN_EXPIRED');

    client.setCookie('pw_at', `${original.slice(0, -2)}xx`, '/api');
    expect((await client.get('/api/auth/me')).body.error.code).toBe('UNAUTHENTICATED');

    const claims = jwt.decode(original);
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ ...claims, exp: 9999999999 })).toString('base64url')}.`;
    client.setCookie('pw_at', none, '/api');
    expect((await client.get('/api/auth/me')).body.error.code).toBe('UNAUTHENTICATED');

    const forged = jwt.sign(
      { ...claims, exp: 9999999999 },
      'some-other-secret-that-is-long-enough!!',
    );
    client.setCookie('pw_at', forged, '/api');
    expect((await client.get('/api/auth/me')).status).toBe(401);
  });

  it('L-06 a revoked session is rejected even while its access token is still valid', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'l6@example.com' });
    await Session.updateMany({}, { revokedAt: new Date(), revokeReason: 'LOGOUT' });
    expect((await client.get('/api/auth/me')).status).toBe(401);
  });
});

describe('refresh rotation (F-*)', () => {
  it('F-01 rotates: new token, old one marked rotated, generation +1', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'f1@example.com' });
    const before = client.cookie('pw_rt');
    const res = await client.post('/api/auth/refresh');
    expect(res.status).toBe(204);
    expect(client.cookie('pw_rt')).not.toBe(before);
    const tokens = await RefreshToken.find().sort({ generation: 1 }).lean();
    expect(tokens.map((t) => t.generation)).toEqual([0, 1]);
    expect(tokens[0].rotatedAt).toBeTruthy();
    expect(tokens[0].replacedByHash).toBe(tokens[1].tokenHash);
    expect((await client.get('/api/auth/me')).status).toBe(200);
  });

  it('F-02 refreshing rolls the 7-day expiry but never extends the 30-day absolute expiry', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'f2@example.com' });
    const { absoluteExpiresAt } = await Session.findOne().lean();

    for (let day = 0; day < 4; day += 1) {
      ctx.clock.advance(6 * DAY);
      expect((await client.post('/api/auth/refresh')).status).toBe(204);
    }
    // Day 24: next token would expire at day 31, so it must be capped at day 30.
    const latest = await RefreshToken.findOne().sort({ generation: -1 }).lean();
    expect(latest.expiresAt.getTime()).toBe(absoluteExpiresAt.getTime());
    expect((await Session.findOne().lean()).absoluteExpiresAt.getTime()).toBe(
      absoluteExpiresAt.getTime(),
    );
  });

  it('F-03 after 30 days the session ends, even with a freshly rotated token', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'f3@example.com' });
    for (let i = 0; i < 4; i += 1) {
      ctx.clock.advance(6 * DAY);
      await client.post('/api/auth/refresh');
    }
    ctx.clock.advance(6 * DAY + 1000); // day 30 + 1s
    const res = await client.post('/api/auth/refresh');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('REFRESH_INVALID');
    expect(client.cookie('pw_rt')).toBeUndefined(); // cookies cleared
  });

  it('F-04 concurrent refreshes with the same token both succeed with the SAME successor', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'f4@example.com' });
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => client.post('/api/auth/refresh')),
    );
    expect(responses.map((r) => r.status)).toEqual([204, 204, 204, 204, 204]);
    const tokenOf = (res) => setCookieFor(res, 'pw_rt').split(';')[0].split('=')[1];
    expect(new Set(responses.map(tokenOf)).size).toBe(1);
    expect(await RefreshToken.countDocuments({ generation: 1 })).toBe(1);
    expect((await Session.findOne().lean()).revokedAt).toBeNull();
  });

  it('F-05 reusing a rotated token after the grace window revokes the session', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'f5@example.com' });
    const old = client.cookie('pw_rt');
    await client.post('/api/auth/refresh');
    const successor = client.cookie('pw_rt');

    ctx.clock.advance(AUTH_LIFETIMES.REFRESH_GRACE_MS + 1000);
    const attacker = createClient(ctx.app);
    attacker.setCookie('pw_rt', old, '/api/auth');
    attacker.setCookie('pw_csrf', client.cookie('pw_csrf'));
    attacker.setCookie('pw_at', client.cookie('pw_at'), '/api');
    expect((await attacker.post('/api/auth/refresh')).status).toBe(401);

    const session = await Session.findOne().lean();
    expect(session.revokeReason).toBe('REFRESH_REUSE');
    // The legitimate successor is now useless too.
    client.setCookie('pw_rt', successor, '/api/auth');
    expect((await client.post('/api/auth/refresh')).status).toBe(401);
    expect((await client.get('/api/auth/me')).status).toBe(401);
  });

  it('F-05b reuse within the grace window returns the same successor and revokes nothing', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'f5b@example.com' });
    const old = client.cookie('pw_rt');
    await client.post('/api/auth/refresh');
    const successor = client.cookie('pw_rt');
    ctx.clock.advance(5000);
    client.setCookie('pw_rt', old, '/api/auth');
    expect((await client.post('/api/auth/refresh')).status).toBe(204);
    expect(client.cookie('pw_rt')).toBe(successor);
    expect((await Session.findOne().lean()).revokedAt).toBeNull();
  });

  it('F-06 no grace once the successor itself has been rotated', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'f6@example.com' });
    const t0 = client.cookie('pw_rt');
    await client.post('/api/auth/refresh'); // t0 → t1
    await client.post('/api/auth/refresh'); // t1 → t2
    client.setCookie('pw_rt', t0, '/api/auth');
    expect((await client.post('/api/auth/refresh')).status).toBe(401);
    expect((await Session.findOne().lean()).revokeReason).toBe('REFRESH_REUSE');
  });

  it('F-07 an unknown token is rejected without revoking anything', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'f7@example.com' });
    const real = client.cookie('pw_rt');
    client.setCookie('pw_rt', 'x'.repeat(43), '/api/auth');
    expect((await client.post('/api/auth/refresh')).status).toBe(401);
    expect((await Session.findOne().lean()).revokedAt).toBeNull();
    client.setCookie('pw_rt', real, '/api/auth');
    expect((await client.post('/api/auth/refresh')).status).toBe(204);
  });

  it('F-08 a token unused for 7 days expires', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'f8@example.com' });
    ctx.clock.advance(7 * DAY + 1000);
    expect((await client.post('/api/auth/refresh')).status).toBe(401);
  });

  it('F-09 refresh fails for a suspended user', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'f9@example.com' });
    await User.updateOne({}, { status: 'SUSPENDED' });
    expect((await client.post('/api/auth/refresh')).status).toBe(401);
  });
});

describe('logout (O-01)', () => {
  it('revokes the session immediately; repeating is harmless', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'o1@example.com' });
    const access = client.cookie('pw_at');
    const refresh = client.cookie('pw_rt');

    const res = await client.post('/api/auth/logout');
    expect(res.status).toBe(204);
    expect((await Session.findOne().lean()).revokeReason).toBe('LOGOUT');
    expect(client.cookie('pw_at')).toBeUndefined();
    expect((await client.post('/api/auth/logout')).status).toBe(204);

    // A copy of the old cookies no longer works.
    const stale = createClient(ctx.app);
    stale.setCookie('pw_at', access, '/api');
    stale.setCookie('pw_rt', refresh, '/api/auth');
    expect((await stale.get('/api/auth/me')).status).toBe(401);
  });

  it('works with an expired access token (session found via the token signature)', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'o2@example.com' });
    ctx.clock.advance(AUTH_LIFETIMES.ACCESS_TOKEN_MS + 1000);
    expect((await client.post('/api/auth/logout')).status).toBe(204);
    expect((await Session.findOne().lean()).revokedAt).toBeTruthy();
  });
});
