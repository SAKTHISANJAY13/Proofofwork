import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { OrganizationInvite, StudentProfile, User } from '@proofwork/shared/models';
import { INVITE_STATUS, ORG_ROLES } from '@proofwork/shared/constants';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
} from '../../test/helpers.js';
import { quarantineRestoredData } from './quarantine.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

describe('quarantine of a restored database', () => {
  it('ends old sessions and public links, and keeps accounts and passwords', async () => {
    const ctx = buildTestApp();
    const student = await signUp(ctx, { email: 'restored@example.com' });
    await student.patch('/api/students/me/profile', { fullName: 'Restored Student' });
    const link = await student.post('/api/students/me/public-link');
    const token = link.body.data.urlPath.split('#')[1];
    await student.patch('/api/students/me/visibility', { discoverable: true });
    await OrganizationInvite.create({
      orgId: new mongoose.Types.ObjectId(),
      email: 'invitee@example.com',
      role: Object.values(ORG_ROLES)[1],
      tokenHash: 'a'.repeat(64),
      expiresAt: new Date(ctx.clock.now().getTime() + 86_400_000),
    });
    const visitor = await createClient(ctx.app).init();
    const profile = () =>
      visitor.get('/api/public/profile', { headers: { 'X-Profile-Token': token } });
    expect((await student.get('/api/auth/me')).status).toBe(200);
    expect((await profile()).status).toBe(200);

    const counts = await quarantineRestoredData({ now: ctx.clock.now() });

    expect(counts).toMatchObject({ invitesRevoked: 1, profilesMadePrivate: 1 });
    expect(counts.sessions).toBeGreaterThan(0);
    // The access token has not expired, yet the session behind it is gone.
    expect((await student.get('/api/auth/me')).status).toBe(401);
    expect((await student.post('/api/auth/refresh')).status).toBe(401);
    expect((await profile()).status).toBe(404);
    expect((await StudentProfile.findOne().lean()).visibility.discoverable).toBe(false);
    expect((await OrganizationInvite.findOne().lean()).status).toBe(INVITE_STATUS.REVOKED);
    expect(await User.countDocuments()).toBe(1);

    expect(await quarantineRestoredData({ now: ctx.clock.now() })).toEqual({
      sessions: 0,
      refreshTokens: 0,
      authTokens: 0,
      insights: 0,
      invitesRevoked: 0,
      profilesMadePrivate: 0,
    });
  });
});
