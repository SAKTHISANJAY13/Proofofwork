import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import pino from 'pino';
import {
  AuditLog,
  AuthToken,
  OrganizationInvite,
  OrganizationMember,
  Session,
  Skill,
  StudentProfile,
  StudentSkill,
  User,
} from '@proofwork/shared/models';
import {
  OTHER_STRONG_PASSWORD,
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';
import {
  accept,
  addMember,
  deleteAccount,
  interleave,
  invite,
  inviteStatus,
  makeOrg,
  membership,
} from '../../test/organizations.js';
import { setupSkills } from '../../test/challenges.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

const USERS = '/api/admin/users';
const AUDIT = '/api/admin/audit-logs';

let ctx;
let admin;
beforeEach(async () => {
  ctx = buildTestApp();
  admin = await seedUser(ctx, { email: 'admin@proofwork.example', role: 'ADMIN' });
});

const student = (name = 'Ada Lovelace', email = 'ada@example.com') =>
  seedUser(ctx, { email, role: 'STUDENT', fullName: name });
const suspend = (id, reason = 'Shared an account.') =>
  admin.client.post(`${USERS}/${id}/suspend`, { reason });
const reactivate = (id) => admin.client.post(`${USERS}/${id}/reactivate`, {});
const signIn = async (email, password = STRONG_PASSWORD) =>
  (await createClient(ctx.app).init()).post('/api/auth/login', { email, password });
const statusOf = async (id) => (await User.findById(id).lean()).status;

describe('user list and detail', () => {
  it('lists newest first with only the allowed fields', async () => {
    await student();
    const res = await admin.client.get(USERS);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body.data.map((u) => u.email)).toEqual([
      'ada@example.com',
      'admin@proofwork.example',
    ]);
    expect(Object.keys(res.body.data[0]).sort()).toEqual(
      [
        'createdAt',
        'email',
        'emailVerified',
        'fullName',
        'id',
        'lastSignInAt',
        'role',
        'status',
      ].sort(),
    );
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2|dataVersion/);
  });

  it('searches names and emails literally, and filters by role and status', async () => {
    const ada = await student();
    await student('Alan Turing', 'alan@example.com');
    const emails = async (query) =>
      (await admin.client.get(`${USERS}?${query}`)).body.data.map((u) => u.email);
    expect(await emails('q=lovel')).toEqual(['ada@example.com']);
    expect(await emails('q=ALAN%40')).toEqual(['alan@example.com']);
    expect(await emails('q=.*')).toEqual([]);
    expect(await emails('role=ADMIN')).toEqual(['admin@proofwork.example']);
    await suspend(ada.id);
    expect(await emails('status=SUSPENDED')).toEqual(['ada@example.com']);
    expect(await emails('status=ACTIVE&role=STUDENT')).toEqual(['alan@example.com']);
  });

  it('pages without repeats, and refuses unknown parameters and edited cursors', async () => {
    for (let i = 0; i < 3; i += 1) await student(`Student ${i}`, `s${i}@example.com`);
    const seen = [];
    let cursor = '';
    do {
      const res = await admin.client.get(`${USERS}?limit=2${cursor}`);
      seen.push(...res.body.data.map((u) => u.id));
      cursor = res.body.meta.nextCursor ? `&cursor=${res.body.meta.nextCursor}` : null;
    } while (cursor !== null);
    expect(new Set(seen).size).toBe(4);
    expect(seen).toHaveLength(4);
    expect((await admin.client.get(`${USERS}?cursor=abc.def`)).status).toBe(400);
    expect((await admin.client.get(`${USERS}?passwordHash=1`)).status).toBe(400);
    expect((await admin.client.get(`${USERS}/not-an-id`)).status).toBe(400);
  });

  it('shows the organization, live sessions and what was done, without profile data', async () => {
    const { owner } = await makeOrg(ctx);
    const res = await admin.client.get(`${USERS}/${owner.id}`);
    expect(res.body.data.organization).toMatchObject({
      name: 'Acme Labs',
      role: 'OWNER',
      otherActiveOwners: 0,
    });
    expect(res.body.data.liveSessions).toBe(1);
    expect(res.body.data.history).toEqual([]);

    const second = await addMember(ctx, owner.orgId, 'OWNER');
    const owners = async () =>
      (await admin.client.get(`${USERS}/${owner.id}`)).body.data.organization.otherActiveOwners;
    expect(await owners()).toBe(1);
    await suspend(second.id);
    expect(await owners()).toBe(0);
  });
});

describe('logs', () => {
  it('never contain what was searched for', async () => {
    const lines = [];
    const logger = pino({ level: 'info' }, { write: (line) => lines.push(line) });
    const logged = buildTestApp({ logger });
    const me = await seedUser(logged, { email: 'logs@proofwork.example', role: 'ADMIN' });
    for (const query of ['q=zqsearch%40x.com', 'role=STUDENT&q=zqsearch', '%71=zqsearch']) {
      expect((await me.client.get(`${USERS}?${query}`)).status).toBe(200);
    }
    await me.client.get(`/API/Admin/Users/?q=zqsearch`);
    const all = lines.join('');
    expect(all).toContain('/api/admin/users?[redacted]');
    expect(all).not.toContain('zqsearch');
  });
});

describe('suspension', () => {
  it('ends every session at once and blocks signing in, refreshing and resetting', async () => {
    const ada = await student();
    const second = await createClient(ctx.app).init();
    await second.post('/api/auth/login', { email: 'ada@example.com', password: STRONG_PASSWORD });
    const anonymous = await createClient(ctx.app).init();
    await anonymous.post('/api/auth/forgot-password', { email: 'ada@example.com' });
    const resetToken = ctx.lastEmailToken('RESET_PASSWORD');

    const res = await suspend(ada.id, 'Shared an account.');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'SUSPENDED', liveSessions: 0 });
    expect(res.body.data.history[0]).toMatchObject({
      action: 'USER_SUSPENDED',
      actor: { id: admin.id, fullName: 'Test User' },
      details: { reason: 'Shared an account.' },
    });

    for (const client of [ada.client, second]) {
      expect((await client.get('/api/auth/me')).status).toBeGreaterThanOrEqual(401);
      expect((await client.post('/api/auth/refresh')).status).toBe(401);
    }
    expect(await Session.countDocuments({ userId: ada.id, revokedAt: null })).toBe(0);
    expect((await Session.findOne({ userId: ada.id }).lean()).revokeReason).toBe('SUSPENDED');
    expect((await signIn('ada@example.com')).body.error.code).toBe('ACCOUNT_SUSPENDED');
    // The wrong password says nothing about the suspension.
    expect((await signIn('ada@example.com', 'wrong password here')).body.error.code).toBe(
      'INVALID_CREDENTIALS',
    );
    expect(await AuthToken.countDocuments({ userId: ada.id, purpose: 'RESET_PASSWORD' })).toBe(0);
    const reset = await anonymous.post('/api/auth/reset-password', {
      token: resetToken,
      newPassword: OTHER_STRONG_PASSWORD,
    });
    expect(reset.body.error.code).toBe('TOKEN_INVALID');
    const jobs = ctx.emailQueue.jobs.length;
    await anonymous.post('/api/auth/forgot-password', { email: 'ada@example.com' });
    expect(ctx.emailQueue.jobs).toHaveLength(jobs);
  });

  it('reactivation restores signing in, not the old sessions', async () => {
    const ada = await student();
    await suspend(ada.id);
    const res = await reactivate(ada.id);
    expect(res.body.data).toMatchObject({ status: 'ACTIVE', liveSessions: 0 });
    expect(res.body.data.history.map((h) => h.action)).toEqual([
      'USER_REACTIVATED',
      'USER_SUSPENDED',
    ]);
    expect((await ada.client.get('/api/auth/me')).status).toBe(401);
    expect((await signIn('ada@example.com')).status).toBe(200);
  });

  it('hides a suspended student from discovery and the public link', async () => {
    const ada = await student();
    const link = await ada.client.post('/api/students/me/public-link');
    const token = link.body.data.urlPath.split('#')[1];
    const open = async () =>
      (
        await createClient(ctx.app).get('/api/public/profile', {
          headers: { 'X-Profile-Token': token },
        })
      ).status;
    expect(await open()).toBe(200);
    await suspend(ada.id);
    expect(await open()).toBe(404);
    expect(await StudentProfile.countDocuments({ userId: ada.id })).toBe(1);
  });

  it('never touches an administrator, so the last one can’t be locked out', async () => {
    const other = await seedUser(ctx, { email: 'second@proofwork.example', role: 'ADMIN' });
    for (const id of [admin.id, other.id]) {
      expect((await suspend(id)).status).toBe(403);
      expect((await reactivate(id)).status).toBe(403);
      expect(await statusOf(id)).toBe('ACTIVE');
    }
    expect(await AuditLog.countDocuments({ action: /USER_/ })).toBe(0);
  });

  it('refuses a repeated change, a missing account and a missing reason', async () => {
    const ada = await student();
    expect((await reactivate(ada.id)).status).toBe(409);
    expect((await suspend(ada.id, '   ')).status).toBe(400);
    expect(
      (await admin.client.post(`${USERS}/${ada.id}/suspend`, { reason: 'x', status: 'ACTIVE' }))
        .status,
    ).toBe(400);
    expect((await suspend(ada.id)).status).toBe(200);
    expect((await suspend(ada.id)).status).toBe(409);
    expect(await AuditLog.countDocuments({ action: 'USER_SUSPENDED' })).toBe(1);
    expect((await suspend(String(new mongoose.Types.ObjectId()))).status).toBe(404);
  });

  it('needs the CSRF header', async () => {
    const ada = await student();
    const res = await admin.client.post(
      `${USERS}/${ada.id}/suspend`,
      { reason: 'x' },
      { csrf: false },
    );
    expect(res.status).toBe(403);
    expect(await statusOf(ada.id)).toBe('ACTIVE');
  });

  it('limits account changes per administrator', async () => {
    const ada = await student();
    const statuses = [];
    for (let i = 0; i < 31; i += 1) statuses.push((await suspend(ada.id)).status);
    expect(statuses.at(-1)).toBe(429);
  });

  it('lets no write of the account commit once suspended', async () => {
    const ada = await student();
    const skills = await setupSkills();
    // Suspension commits while the claim is in flight: the claim's guard refuses it.
    const { first } = await interleave(
      StudentSkill,
      'create',
      () => ada.client.post('/api/students/me/skills', { skillId: String(skills.strings._id) }),
      () => suspend(ada.id),
      { wait: 5_000 },
    );
    expect(await statusOf(ada.id)).toBe('SUSPENDED');
    const claims = await StudentSkill.countDocuments({ studentId: ada.id });
    // Either the claim committed first (and the suspension waited), or nothing was written.
    expect(claims).toBe(first.status < 300 ? 1 : 0);
  });

  it('beats a sign-in that had already checked the password', async () => {
    const ada = await student();
    await Session.deleteMany({ userId: ada.id });
    const client = await createClient(ctx.app).init();
    const { first } = await interleave(
      Session,
      'create',
      () => client.post('/api/auth/login', { email: 'ada@example.com', password: STRONG_PASSWORD }),
      () => suspend(ada.id),
      { wait: 5_000 },
    );
    expect(await statusOf(ada.id)).toBe('SUSPENDED');
    expect(await Session.countDocuments({ userId: ada.id, revokedAt: null })).toBe(0);
    if (first.status === 200) expect((await client.get('/api/auth/me')).status).not.toBe(200);
  });

  it('redacts the reason and the reference when the account is deleted', async () => {
    const ada = await student();
    await suspend(ada.id, 'Reported by Grace about ada@example.com');
    await reactivate(ada.id);
    ada.client = await createClient(ctx.app).init();
    await ada.client.post('/api/auth/login', {
      email: 'ada@example.com',
      password: STRONG_PASSWORD,
    });
    expect((await deleteAccount(ada)).status).toBe(204);

    const entries = await AuditLog.find({ targetType: 'USER' }).lean();
    expect(entries).toHaveLength(2);
    expect(JSON.stringify(entries)).not.toMatch(new RegExp(`${ada.id}|Grace|ada@`));
    const res = await admin.client.get(`${AUDIT}?action=USER_SUSPENDED`);
    expect(res.body.data[0]).toMatchObject({
      target: { type: 'USER', id: null },
      subject: null,
      details: { reasonRedacted: true },
    });
  });
});

describe('audit log', () => {
  it('lists newest first, filters, pages and returns only listed details', async () => {
    const ada = await student();
    await AuditLog.create({
      action: 'ORG_APPROVED',
      role: 'ADMIN',
      targetType: 'ORGANIZATION',
      targetId: new mongoose.Types.ObjectId(),
      details: { revision: 1, secret: 'zqSECRET', note: { body: 'zqNOTE' } },
      at: new Date(ctx.clock.now().getTime() - 60_000),
    });
    await suspend(ada.id);

    const all = await admin.client.get(`${AUDIT}?limit=1`);
    expect(all.body.data.map((e) => e.action)).toEqual(['USER_SUSPENDED']);
    const next = await admin.client.get(`${AUDIT}?limit=1&cursor=${all.body.meta.nextCursor}`);
    expect(next.body.data).toEqual([
      expect.objectContaining({
        action: 'ORG_APPROVED',
        actor: null,
        subject: null,
        details: { revision: 1 },
      }),
    ]);
    expect(next.body.meta.nextCursor).toBeNull();
    expect(JSON.stringify(next.body)).not.toContain('zq');
    const filtered = await admin.client.get(`${AUDIT}?targetType=USER&targetId=${ada.id}`);
    expect(filtered.body.data).toHaveLength(1);
    expect(filtered.body.data[0].subject).toEqual({ id: ada.id, fullName: 'Ada Lovelace' });
    expect((await admin.client.get(`${AUDIT}?action=NOPE`)).status).toBe(400);
  });

  it('has no way to add, change or delete an entry', async () => {
    await suspend((await student()).id);
    const [entry] = (await admin.client.get(AUDIT)).body.data;
    expect((await admin.client.post(AUDIT, {})).status).toBe(404);
    expect((await admin.client.patch(`${AUDIT}/${entry.id}`, {})).status).toBe(404);
    expect((await admin.client.del(`${AUDIT}/${entry.id}`)).status).toBe(404);
    expect(await AuditLog.countDocuments({ action: 'USER_SUSPENDED' })).toBe(1);
  });
});

describe('dashboard counts and skills', () => {
  it('counts accounts, organizations and challenges', async () => {
    const ada = await student();
    await suspend(ada.id);
    await makeOrg(ctx, { status: 'PENDING' });
    const { data } = (await admin.client.get('/api/admin/stats')).body;
    expect(data.users).toEqual({
      STUDENT: { ACTIVE: 0, SUSPENDED: 1 },
      EMPLOYER: { ACTIVE: 1, SUSPENDED: 0 },
      ADMIN: { ACTIVE: 1, SUSPENDED: 0 },
    });
    expect(data.organizations).toEqual({ PENDING: 1, ACTIVE: 0, REJECTED: 0, SUSPENDED: 0 });
    expect(data.challenges).toEqual({ DRAFT: 0, PUBLISHED: 0, ARCHIVED: 0 });
  });

  it('lists retired skills too, with what refers to each', async () => {
    const skills = await setupSkills();
    const ada = await student();
    await ada.client.post('/api/students/me/skills', { skillId: String(skills.strings._id) });
    await Skill.updateOne({ _id: skills.strings._id }, { status: 'INACTIVE' });
    const res = await admin.client.get('/api/admin/skills');
    const strings = res.body.data.find((s) => s.slug === 'strings');
    expect(strings).toMatchObject({
      active: false,
      claims: 1,
      publishedChallenges: 0,
      evidenceRows: 0,
    });
    expect(res.body.data).toHaveLength(await Skill.countDocuments());
    expect(JSON.stringify(res.body)).not.toContain('claimVersion');
    expect((await admin.client.post('/api/admin/skills', {})).status).toBe(404);
  });
});

describe('organization administration', () => {
  it('searches by name and shows every member with their account status', async () => {
    const { orgId, owner } = await makeOrg(ctx, { name: 'Acme Labs' });
    await makeOrg(ctx, { name: 'Initech' });
    const recruiter = await addMember(ctx, orgId, 'RECRUITER', { fullName: 'Radia Perlman' });
    await suspend(recruiter.id);

    const list = await admin.client.get('/api/admin/organizations?status=ACTIVE&q=acme');
    expect(list.body.data.map((o) => o.name)).toEqual(['Acme Labs']);
    expect(
      (await admin.client.get('/api/admin/organizations?status=ACTIVE&q=(')).body.data,
    ).toEqual([]);

    const detail = (await admin.client.get(`/api/admin/organizations/${orgId}`)).body.data;
    expect(detail.owners.map((o) => o.userId)).toEqual([owner.id]);
    expect(detail.members.map((m) => [m.role, m.accountStatus])).toEqual([
      ['OWNER', 'ACTIVE'],
      ['RECRUITER', 'SUSPENDED'],
    ]);
    expect(detail).not.toHaveProperty('notes');
    // Administrators never use an organization's own routes.
    expect((await admin.client.get(`/api/organizations/${orgId}/saved-candidates`)).status).toBe(
      403,
    );
  });
});

describe('invitations of a suspended account', () => {
  const guest = (email) => seedUser(ctx, { email });
  const stored = (id) => OrganizationInvite.findById(id).lean();

  it('revokes the pending ones, and reactivating restores none', async () => {
    const { owner } = await makeOrg(ctx);
    const sent = await invite(ctx, owner, 'new@acme.example', 'OWNER');
    const invited = await guest('new@acme.example');

    expect((await suspend(owner.id)).status).toBe(200);
    expect(await stored(sent.id)).toMatchObject({
      status: 'REVOKED',
      revokedAt: ctx.clock.now(),
    });
    const refused = await accept(invited, sent.token);
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('TOKEN_INVALID');

    expect((await reactivate(owner.id)).status).toBe(200);
    expect(await inviteStatus(sent.id)).toBe('REVOKED');
    expect((await accept(invited, sent.token)).status).toBe(400);
    expect(await membership(invited.id)).toBeNull();
  });

  it('leaves accepted, expired, revoked and other people\u2019s invitations as they were', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const other = await addMember(ctx, orgId, 'OWNER');
    const accepted = await invite(ctx, owner, 'joined@acme.example');
    expect((await accept(await guest('joined@acme.example'), accepted.token)).status).toBe(200);
    const revoked = await invite(ctx, owner, 'revoked@acme.example');
    await owner.client.del(`/api/organizations/${orgId}/invites/${revoked.id}`);
    const expired = await invite(ctx, owner, 'expired@acme.example');
    // Through the driver: the model refuses to change an expiry.
    await OrganizationInvite.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(expired.id) },
      { $set: { expiresAt: new Date(ctx.clock.now().getTime() - 1000) } },
    );
    const theirs = await invite(ctx, other, 'theirs@acme.example');
    const before = await Promise.all([accepted, revoked, expired, theirs].map((i) => stored(i.id)));

    expect((await suspend(owner.id)).status).toBe(200);
    expect(
      await Promise.all([accepted, revoked, expired, theirs].map((i) => stored(i.id))),
    ).toEqual(before);
    expect((await accept(await guest('theirs@acme.example'), theirs.token)).status).toBe(200);
  });

  it('revokes nothing if the suspension does not commit', async () => {
    const { owner } = await makeOrg(ctx);
    const sent = await invite(ctx, owner, 'new@acme.example');
    vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('audit down'));
    expect((await suspend(owner.id)).status).toBe(500);
    expect(await statusOf(owner.id)).toBe('ACTIVE');
    expect(await inviteStatus(sent.id)).toBe('PENDING');
  });

  it('cannot be accepted while the suspension is committing', async () => {
    const { owner } = await makeOrg(ctx);
    const sent = await invite(ctx, owner, 'new@acme.example');
    const invited = await guest('new@acme.example');
    // The revocation is written but not committed when the acceptance starts.
    const { first, second } = await interleave(
      AuditLog,
      'create',
      () => suspend(owner.id),
      () => accept(invited, sent.token),
    );
    expect(first.status).toBe(200);
    expect(second.status).toBe(400);
    expect(await inviteStatus(sent.id)).toBe('REVOKED');
    expect(await membership(invited.id)).toBeNull();
  });

  it('stays consistent when an acceptance is already under way', async () => {
    const { owner } = await makeOrg(ctx);
    const sent = await invite(ctx, owner, 'new@acme.example');
    const invited = await guest('new@acme.example');
    const { first, second } = await interleave(
      OrganizationMember,
      'create',
      () => accept(invited, sent.token),
      () => suspend(owner.id),
    );
    expect(second.status).toBe(200);
    // Whichever committed first, membership and invitation agree.
    const joined = first.status === 200;
    expect(Boolean(await membership(invited.id))).toBe(joined);
    expect(await inviteStatus(sent.id)).toBe(joined ? 'ACCEPTED' : 'REVOKED');
  });
});
