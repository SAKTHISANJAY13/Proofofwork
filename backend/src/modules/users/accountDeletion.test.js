import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { AuditLog, RefreshToken, Session, User } from '@proofwork/shared/models';
import { hashPassword } from '../../lib/passwords.js';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
} from '../../test/helpers.js';
import { ACCOUNT_DELETION_STEPS } from './accountDeletion.service.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const del = (client, body = { password: STRONG_PASSWORD, confirm: 'DELETE' }) =>
  client.del('/api/users/me', body);

/** Every document in every collection, as one string (ObjectIds become hex strings). */
async function dumpDatabase() {
  const collections = await mongoose.connection.db.listCollections().toArray();
  const out = [];
  for (const { name } of collections) {
    out.push(JSON.stringify(await mongoose.connection.db.collection(name).find().toArray()));
  }
  return out.join('\n');
}

describe('account deletion (D-*)', () => {
  it('D-01 wrong password → 401, nothing deleted or revoked', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'd1@example.com' });
    const res = await del(client, { password: 'not my password!!', confirm: 'DELETE' });
    expect(res.status).toBe(401);
    expect(await User.countDocuments()).toBe(1);
    expect(await Session.countDocuments({ revokedAt: null })).toBe(1);
  });

  it('D-02 missing or wrong confirmation → 400', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'd2@example.com' });
    expect((await del(client, { password: STRONG_PASSWORD })).status).toBe(400);
    expect((await del(client, { password: STRONG_PASSWORD, confirm: 'delete' })).status).toBe(400);
    expect(await User.countDocuments()).toBe(1);
  });

  it('D-03 admins cannot delete themselves through the API', async () => {
    const ctx = buildTestApp();
    await User.create({
      email: 'admin@example.com',
      passwordHash: await hashPassword(STRONG_PASSWORD),
      fullName: 'Admin',
      role: 'ADMIN',
      emailVerifiedAt: new Date(),
    });
    const admin = await createClient(ctx.app).init();
    await admin.post('/api/auth/login', { email: 'admin@example.com', password: STRONG_PASSWORD });
    const res = await del(admin);
    expect(res.status).toBe(403);
    expect(await User.countDocuments({ role: 'ADMIN' })).toBe(1);
  });

  it('D-04 deletes every trace of the user, leaves other users intact, audits without identity', async () => {
    const ctx = buildTestApp();
    const victim = await signUp(ctx, { email: 'd4-victim@example.com' });
    await createClient(ctx.app)
      .init()
      .then((c) =>
        c.post('/api/auth/login', { email: 'd4-victim@example.com', password: STRONG_PASSWORD }),
      ); // 2nd device
    await victim.post('/api/auth/refresh'); // rotated tokens
    await createClient(ctx.app)
      .init()
      .then((c) => c.post('/api/auth/forgot-password', { email: 'd4-victim@example.com' })); // reset token
    const keeper = await signUp(ctx, { email: 'd4-keeper@example.com' });

    const victimUser = await User.findOne({ email: 'd4-victim@example.com' }).lean();
    const victimId = String(victimUser._id);
    const victimSessionIds = (await Session.find({ userId: victimUser._id }).lean()).map((s) =>
      String(s._id),
    );
    const victimTokenHashes = (
      await RefreshToken.find({ sessionId: { $in: victimSessionIds } }).lean()
    ).map((t) => t.tokenHash);
    expect(victimSessionIds.length).toBe(2);
    expect(victimTokenHashes.length).toBeGreaterThanOrEqual(3);

    const res = await del(victim);
    expect(res.status).toBe(204);
    expect(victim.cookie('pw_at')).toBeUndefined();

    // No leftovers: search EVERY collection for the user's id, email, sessions, tokens.
    const dump = await dumpDatabase();
    for (const needle of [
      victimId,
      'd4-victim@example.com',
      ...victimSessionIds,
      ...victimTokenHashes,
    ]) {
      expect(dump).not.toContain(needle);
    }

    // Audit entry exists and carries no identity.
    const audit = await AuditLog.findOne({ action: 'ACCOUNT_DELETED' }).lean();
    expect(audit).toMatchObject({ role: 'STUDENT' });
    expect(Object.keys(audit).sort()).toEqual(['__v', '_id', 'action', 'at', 'role']);

    // The other user is untouched.
    expect((await keeper.get('/api/auth/me')).status).toBe(200);
    // The same browser can keep using the site (it got a fresh anonymous CSRF
    // token), but the deleted account can no longer sign in.
    const again = await victim.post('/api/auth/login', {
      email: 'd4-victim@example.com',
      password: STRONG_PASSWORD,
    });
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('D-04b every registered deletion step is covered by the no-leftovers test', () => {
    // When a later phase adds a step, it must also extend D-04's seeded data.
    expect(ACCOUNT_DELETION_STEPS.map((s) => s.name)).toEqual([
      'refreshTokens',
      'sessions',
      'authTokens',
      'user',
    ]);
  });

  it('D-05 if a step fails, nothing is deleted, but sessions are still revoked', async () => {
    const failing = [
      ...ACCOUNT_DELETION_STEPS.slice(0, 2),
      {
        name: 'boom',
        run: async () => {
          throw new Error('simulated failure');
        },
      },
      ...ACCOUNT_DELETION_STEPS.slice(2),
    ];
    const ctx = buildTestApp({ deletionSteps: failing });
    const client = await signUp(ctx, { email: 'd5@example.com' });
    const res = await del(client);
    expect(res.status).toBe(500);

    // Transaction rolled back: user, sessions and tokens still exist…
    expect(await User.countDocuments()).toBe(1);
    expect(await Session.countDocuments()).toBe(1);
    expect(await RefreshToken.countDocuments()).toBeGreaterThan(0);
    expect(await AuditLog.countDocuments()).toBe(0);
    // …but every session was revoked first, so no device stays signed in.
    expect((await Session.findOne().lean()).revokeReason).toBe('ACCOUNT_DELETED');
    expect((await client.get('/api/auth/me')).status).toBe(401);
  });

  it('D-07 requires authentication and is rate limited', async () => {
    const ctx = buildTestApp();
    const anon = await createClient(ctx.app).init();
    expect((await del(anon)).status).toBe(401);
    const client = await signUp(ctx, { email: 'd7@example.com' });
    for (let i = 0; i < 5; i += 1)
      await del(client, { password: 'wrong password!!', confirm: 'DELETE' });
    expect((await del(client)).status).toBe(429);
  });
});
