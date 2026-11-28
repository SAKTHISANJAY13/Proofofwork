import { Writable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import {
  AuditLog,
  Organization,
  OrganizationInvite,
  OrganizationMember,
} from '@proofwork/shared/models';
import { sha256 } from '@proofwork/shared/crypto';
import { createLogger } from '../../config/logger.js';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';
import {
  INVITES,
  ORGS,
  accept,
  addMember,
  employer,
  invite,
  inviteStatus,
  lastInviteToken,
  makeOrg,
  membership,
  signInAgain,
} from '../../test/organizations.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

let ctx;
beforeEach(() => {
  ctx = buildTestApp();
});

const DAY = 24 * 60 * 60 * 1000;
const invitesUrl = (orgId, id = '') => `${ORGS}/${orgId}/invites${id && `/${id}`}`;
const send = (owner, body, orgId = owner.orgId) => owner.client.post(invitesUrl(orgId), body);
const setStatus = (orgId, status) => Organization.updateOne({ _id: orgId }, { $set: { status } });
const anonymous = () => createClient(ctx.app).init();
const preview = async (token) => (await anonymous()).post(`${INVITES}/preview`, { token });
const errorOf = (res) => {
  const { requestId: _unique, ...error } = res.body.error;
  return { status: res.status, ...error };
};
const inviteJobs = () => ctx.emailQueue.jobs.filter((j) => j.template === 'ORG_INVITE');

/** An active organization and an employer invited to it. */
async function invited(role = 'RECRUITER') {
  const { orgId, owner } = await makeOrg(ctx);
  const person = await employer(ctx, { email: 'grace@example.com' });
  const sent = await invite(ctx, owner, 'grace@example.com', role);
  return { orgId, owner, person, ...sent };
}

describe('sending an invitation', () => {
  it('stores only a hash, expires in 7 days and queues a sealed token', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const res = await send(owner, { email: '  Grace@Example.COM ', role: 'RECRUITER' });

    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({
      id: expect.any(String),
      email: 'grace@example.com',
      role: 'RECRUITER',
      status: 'PENDING',
      expiresAt: new Date(ctx.clock.now().getTime() + 7 * DAY).toISOString(),
      createdAt: expect.any(String),
    });

    const token = lastInviteToken(ctx);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256 bits
    const doc = await OrganizationInvite.findById(res.body.data.id).lean();
    expect(doc.tokenHash).toBe(sha256(token));
    expect(String(doc.invitedBy)).toBe(owner.id);
    expect(String(doc.orgId)).toBe(orgId);
    expect(inviteJobs()).toEqual([
      { template: 'ORG_INVITE', inviteId: res.body.data.id, sealedToken: expect.any(String) },
    ]);

    // The raw token and the address are nowhere they shouldn't be.
    expect(JSON.stringify(res.body)).not.toContain(token);
    expect(JSON.stringify(doc)).not.toContain(token);
    expect(JSON.stringify(inviteJobs())).not.toContain(token);
    expect(JSON.stringify(inviteJobs())).not.toContain('grace');
  });

  it('answers the same way for every kind of address outside the organization', async () => {
    const { owner } = await makeOrg(ctx);
    const elsewhere = await makeOrg(ctx, { name: 'Elsewhere' });
    const student = await seedUser(ctx, { email: 'student@example.com', role: 'STUDENT' });
    const admin = await seedUser(ctx, { email: 'admin@example.com', role: 'ADMIN' });
    const free = await employer(ctx, { email: 'free@example.com' });

    const addresses = [
      'nobody@example.com',
      student.user.email,
      admin.user.email,
      free.user.email,
      elsewhere.owner.user.email,
    ];
    const responses = [];
    for (const email of addresses) responses.push(await send(owner, { email, role: 'RECRUITER' }));

    expect(responses.map((r) => r.status)).toEqual(addresses.map(() => 201));
    // Apart from the values that name this particular invitation, they are identical.
    const shapes = responses.map(({ body }) =>
      JSON.stringify({
        ...body.data,
        id: typeof body.data.id,
        email: typeof body.data.email,
        createdAt: typeof body.data.createdAt,
        expiresAt: typeof body.data.expiresAt,
      }),
    );
    expect(new Set(shapes).size).toBe(1);
    expect(inviteJobs()).toHaveLength(addresses.length);
  });

  it('refuses someone who is already a member of this organization', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const colleague = await addMember(ctx, orgId, 'RECRUITER', { email: 'mate@acme.example' });
    for (const email of [colleague.user.email.toUpperCase(), owner.user.email]) {
      const res = await send(owner, { email, role: 'OWNER' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('ALREADY_MEMBER');
    }
    expect(await OrganizationInvite.countDocuments()).toBe(0);
    expect(inviteJobs()).toHaveLength(0);
  });

  it('allows one pending invitation per address in an organization', async () => {
    const { owner } = await makeOrg(ctx);
    const other = await makeOrg(ctx, { name: 'Other' });
    await invite(ctx, owner, 'grace@example.com');
    const res = await send(owner, { email: 'GRACE@example.com', role: 'OWNER' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVITE_EXISTS');
    // Another organization may invite the same person.
    await invite(ctx, other.owner, 'grace@example.com');
  });

  it('an expired invitation is replaced', async () => {
    const { owner } = await makeOrg(ctx);
    const old = await invite(ctx, owner, 'grace@example.com');
    ctx.clock.advance(7 * DAY);
    const fresh = await invite(ctx, await signInAgain(ctx, owner), 'grace@example.com');

    expect(await inviteStatus(old.id)).toBe('EXPIRED');
    expect(await inviteStatus(fresh.id)).toBe('PENDING');
    expect(fresh.token).not.toBe(old.token);
  });

  it('simultaneous invitations to one address leave exactly one (5 rounds)', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    for (let round = 0; round < 5; round += 1) {
      const body = { email: `burst${round}@example.com`, role: 'RECRUITER' };
      const results = await Promise.all([1, 2, 3].map(() => send(owner, body)));
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      expect(
        await OrganizationInvite.countDocuments({ orgId, email: body.email, status: 'PENDING' }),
      ).toBe(1);
    }
    expect(inviteJobs()).toHaveLength(5);
  });

  it('if the email cannot be queued, answers 503 and leaves nothing usable', async () => {
    const { owner } = await makeOrg(ctx);
    ctx.emailQueue.failNext = true;
    const res = await send(owner, { email: 'grace@example.com', role: 'RECRUITER' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(await OrganizationInvite.countDocuments({ status: 'PENDING' })).toBe(0);
    await invite(ctx, owner, 'grace@example.com'); // trying again works
  });

  it.each(['PENDING', 'REJECTED', 'SUSPENDED'])(
    'is refused while the organization is %s',
    async (status) => {
      const { owner } = await makeOrg(ctx, { status });
      const res = await send(owner, { email: 'grace@example.com', role: 'RECRUITER' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ORG_NOT_ACTIVE');
      expect(await OrganizationInvite.countDocuments()).toBe(0);
    },
  );

  it('needs a verified owner', async () => {
    const { owner } = await makeOrg(ctx, { verified: false });
    const res = await send(owner, { email: 'grace@example.com', role: 'RECRUITER' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('is refused for recruiters and for other organizations', async () => {
    const { orgId } = await makeOrg(ctx);
    const recruiter = await addMember(ctx, orgId);
    const rival = await makeOrg(ctx, { name: 'Rival' });
    const body = { email: 'grace@example.com', role: 'OWNER' };

    expect((await send(recruiter, body)).status).toBe(403);
    expect((await send(rival.owner, body, orgId)).status).toBe(404);
    expect(await OrganizationInvite.countDocuments()).toBe(0);
  });

  it.each([
    {},
    { email: 'grace@example.com' },
    { role: 'RECRUITER' },
    { email: 'not-an-email', role: 'RECRUITER' },
    { email: ['a@example.com'], role: 'RECRUITER' },
    { email: 'a@example.com', role: 'ADMIN' },
    { email: 'a@example.com', role: 'RECRUITER', status: 'ACCEPTED' },
    { email: 'a@example.com', role: 'RECRUITER', expiresAt: '2099-01-01' },
  ])('rejects the body %j', async (body) => {
    const { owner } = await makeOrg(ctx);
    expect((await send(owner, body)).status).toBe(400);
    expect(await OrganizationInvite.countDocuments()).toBe(0);
  });

  it('is limited to 20 a day for the whole organization', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const second = await addMember(ctx, orgId, 'OWNER');
    for (let i = 0; i < 20; i += 1) {
      await invite(ctx, i % 2 ? owner : second, `bulk${i}@example.com`);
    }
    for (const who of [owner, second]) {
      const res = await send(who, { email: 'one-more@example.com', role: 'RECRUITER' });
      expect(res.status).toBe(429);
    }
    const other = await makeOrg(ctx, { name: 'Other' });
    await invite(ctx, other.owner, 'one-more@example.com');
  });
});

describe('listing and revoking', () => {
  it('lists the invitations that can still be accepted, newest first', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const first = await invite(ctx, owner, 'first@example.com');
    const second = await invite(ctx, owner, 'second@example.com', 'OWNER');
    const gone = await invite(ctx, owner, 'gone@example.com');
    await owner.client.del(invitesUrl(orgId, gone.id));
    await OrganizationInvite.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(first.id) },
      { $set: { createdAt: new Date(2020, 0, 1) } },
    );

    const res = await owner.client.get(invitesUrl(orgId));
    expect(res.status).toBe(200);
    expect(res.body.data.map((i) => i.id)).toEqual([second.id, first.id]);
    expect(Object.keys(res.body.data[0]).sort()).toEqual(
      ['createdAt', 'email', 'expiresAt', 'id', 'role', 'status'].sort(),
    );
  });

  it('leaves out expired invitations', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    await OrganizationInvite.create({
      orgId,
      email: 'old@example.com',
      role: 'RECRUITER',
      tokenHash: sha256('old'),
      expiresAt: ctx.clock.now(),
    });
    expect((await owner.client.get(invitesUrl(orgId))).body.data).toEqual([]);
  });

  it('is owner-only and private to the organization', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const recruiter = await addMember(ctx, orgId);
    const rival = await makeOrg(ctx, { name: 'Rival' });
    const sent = await invite(ctx, owner, 'grace@example.com');

    expect((await recruiter.client.get(invitesUrl(orgId))).status).toBe(403);
    expect((await recruiter.client.del(invitesUrl(orgId, sent.id))).status).toBe(403);
    expect((await rival.owner.client.get(invitesUrl(orgId))).status).toBe(404);
    expect((await rival.owner.client.del(invitesUrl(orgId, sent.id))).status).toBe(404);
    // Through the rival's own organization id: the invitation isn't theirs.
    expect((await rival.owner.client.del(invitesUrl(rival.orgId, sent.id))).status).toBe(404);
    expect(await inviteStatus(sent.id)).toBe('PENDING');
  });

  it('revoking works once and stops the link', async () => {
    const { orgId, owner, person, id, token } = await invited();
    expect((await owner.client.del(invitesUrl(orgId, id))).status).toBe(204);
    expect(await inviteStatus(id)).toBe('REVOKED');
    expect((await owner.client.del(invitesUrl(orgId, id))).status).toBe(404);
    expect((await accept(person, token)).body.error.code).toBe('TOKEN_INVALID');
  });

  it.each(['PENDING', 'REJECTED', 'SUSPENDED'])('both work while %s', async (status) => {
    const { orgId, owner, id } = await invited();
    await setStatus(orgId, status);
    expect((await owner.client.get(invitesUrl(orgId))).status).toBe(200);
    expect((await owner.client.del(invitesUrl(orgId, id))).status).toBe(204);
  });
});

describe('previewing a link', () => {
  it('shows only the organization, role, masked address and expiry, and uses nothing up', async () => {
    const { id, token } = await invited();
    for (let i = 0; i < 2; i += 1) {
      const res = await preview(token);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: {
          organizationName: 'Acme Labs',
          role: 'RECRUITER',
          emailHint: 'g***@example.com',
          expiresAt: expect.any(String),
        },
      });
    }
    expect(await inviteStatus(id)).toBe('PENDING');
  });

  it('gives one identical answer for every unusable link', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const person = await employer(ctx, { email: 'used@example.com' });
    const revoked = await invite(ctx, owner, 'revoked@example.com');
    await owner.client.del(invitesUrl(orgId, revoked.id));
    const used = await invite(ctx, owner, 'used@example.com');
    await accept(person, used.token);
    const elsewhere = await makeOrg(ctx, { name: 'Suspended Soon' });
    const suspended = await invite(ctx, elsewhere.owner, 'waiting@example.com');
    await setStatus(elsewhere.orgId, 'SUSPENDED');
    await OrganizationInvite.create({
      orgId,
      email: 'expired@example.com',
      role: 'RECRUITER',
      tokenHash: sha256('an-expired-invitation-token'),
      expiresAt: ctx.clock.now(),
    });

    const tokens = [
      'a-token-that-never-existed-000000',
      revoked.token,
      used.token,
      suspended.token,
      'an-expired-invitation-token',
    ];
    const previews = [];
    const accepts = [];
    for (const token of tokens) {
      previews.push(errorOf(await preview(token)));
      accepts.push(errorOf(await accept(await employer(ctx), token)));
    }
    const expected = {
      status: 400,
      code: 'TOKEN_INVALID',
      message: 'This invitation is invalid or has expired.',
    };
    expect(previews).toEqual(tokens.map(() => expected));
    expect(accepts).toEqual(tokens.map(() => expected));
  });

  it('takes the token only from the body', async () => {
    const { token } = await invited();
    const client = await anonymous();
    expect((await client.get(`${INVITES}/${token}`)).status).toBe(404);
    expect((await client.get(`${INVITES}/preview?token=${token}`)).status).toBe(404);
    expect((await client.post(`${INVITES}/preview?token=${token}`, {})).status).toBe(400);
  });

  it.each([{}, { token: 'short' }, { token: { $ne: null } }, { token: 'x'.repeat(129) }])(
    'rejects the body %j',
    async (body) => {
      const client = await anonymous();
      expect((await client.post(`${INVITES}/preview`, body)).status).toBe(400);
    },
  );

  it('is limited to 30 per 15 minutes per address', async () => {
    const client = await anonymous();
    const body = { token: 'a-token-that-never-existed-000000' };
    for (let i = 0; i < 30; i += 1) {
      expect((await client.post(`${INVITES}/preview`, body)).status).toBe(400);
    }
    expect((await client.post(`${INVITES}/preview`, body)).status).toBe(429);
  });
});

describe('accepting', () => {
  it.each(['RECRUITER', 'OWNER'])('joins as %s, once', async (role) => {
    const { orgId, person, id, token } = await invited(role);
    const res = await accept(person, token);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ role, organization: { id: orgId, status: 'ACTIVE' } });
    expect(await membership(person.id)).toMatchObject({ role });
    const doc = await OrganizationInvite.findById(id).lean();
    expect(doc).toMatchObject({ status: 'ACCEPTED', acceptedAt: ctx.clock.now() });
    expect(String(doc.acceptedBy)).toBe(person.id);
    const audit = await AuditLog.findOne({ action: 'ORG_MEMBER_JOINED' }).lean();
    expect(String(audit.subjectId)).toBe(person.id);
    expect(audit.details).toEqual({ role });
    expect(JSON.stringify(audit)).not.toContain('@');

    expect((await accept(person, token)).body.error.code).toBe('TOKEN_INVALID');
  });

  it('works for someone who registers after receiving the invitation', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const { token } = await invite(ctx, owner, 'new@example.com');
    const client = await createClient(ctx.app).init();
    await client.post('/api/auth/register', {
      email: 'New@Example.com',
      password: STRONG_PASSWORD,
      fullName: 'New Person',
      role: 'EMPLOYER',
    });
    const login = () =>
      client.post('/api/auth/login', { email: 'new@example.com', password: STRONG_PASSWORD });
    await login();
    // Signed in but not yet verified: having the link doesn't replace verification.
    const early = await client.post(`${INVITES}/accept`, { token });
    expect(early.body.error.code).toBe('EMAIL_NOT_VERIFIED');

    await client.post('/api/auth/verify-email', { token: ctx.lastEmailToken('VERIFY_EMAIL') });
    await login();
    const res = await client.post(`${INVITES}/accept`, { token });
    expect(res.status).toBe(200);
    expect(res.body.data.organization.id).toBe(orgId);
  });

  it('refuses another account, leaving the invitation for the right one', async () => {
    const { person, id, token } = await invited();
    const intruder = await employer(ctx, { email: 'grace@example.org' });

    const res = await accept(intruder, token);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('INVITE_EMAIL_MISMATCH');
    expect(JSON.stringify(res.body)).not.toContain('grace@example.com');
    expect(await membership(intruder.id)).toBeNull();
    expect(await inviteStatus(id)).toBe('PENDING');
    expect((await accept(person, token)).status).toBe(200);
  });

  it('refuses someone already in an organization, keeping the invitation (D1)', async () => {
    const { person, id, token } = await invited();
    const other = await makeOrg(ctx, { name: 'Current Employer' });
    await OrganizationMember.create({ orgId: other.orgId, userId: person.id, role: 'RECRUITER' });

    const res = await accept(person, token);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_MEMBER');
    expect(String((await membership(person.id)).orgId)).toBe(other.orgId);
    expect(await inviteStatus(id)).toBe('PENDING');
  });

  it.each(['STUDENT', 'ADMIN'])('refuses a %s account with that address', async (role) => {
    const { owner } = await makeOrg(ctx);
    const { id, token } = await invite(ctx, owner, 'someone@example.com');
    const person = await seedUser(ctx, { email: 'someone@example.com', role });
    const res = await accept(person, token);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(await membership(person.id)).toBeNull();
    expect(await inviteStatus(id)).toBe('PENDING');
  });

  it('needs a signed-in account and the CSRF header', async () => {
    const { person, token } = await invited();
    expect((await (await anonymous()).post(`${INVITES}/accept`, { token })).status).toBe(401);
    const res = await person.client.post(`${INVITES}/accept`, { token }, { csrf: false });
    expect(res.body.error.code).toBe('CSRF_INVALID');
    expect(await membership(person.id)).toBeNull();
  });

  it('refuses an invitation at the moment it expires', async () => {
    const { person, token } = await invited();
    ctx.clock.advance(7 * DAY);
    const later = await signInAgain(ctx, person);
    expect((await accept(later, token)).body.error.code).toBe('TOKEN_INVALID');
  });

  it('accepts only the token: no organization or role from the client', async () => {
    const { person, token } = await invited();
    for (const extra of [{ role: 'OWNER' }, { orgId: '0123456789abcdef01234567' }]) {
      const res = await person.client.post(`${INVITES}/accept`, { token, ...extra });
      expect(res.status).toBe(400);
    }
    expect(await membership(person.id)).toBeNull();
  });

  it('is limited to 10 per 15 minutes per account', async () => {
    const person = await employer(ctx);
    for (let i = 0; i < 10; i += 1) {
      expect((await accept(person, `never-existed-token-number-${i}-00000`)).status).toBe(400);
    }
    expect((await accept(person, 'never-existed-token-number-x-00000')).status).toBe(429);
  });
});

describe('secrets in logs', () => {
  it('no log line contains an invitation token or an invited address', async () => {
    const lines = [];
    const sink = new Writable({
      write(chunk, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    ctx = buildTestApp({ logger: createLogger({ level: 'trace', destination: sink }) });

    const { owner, person, token } = await invited();
    await preview(token);
    await accept(await employer(ctx), token); // mismatch
    await accept(person, token);
    await accept(person, token); // already used
    ctx.emailQueue.failNext = true;
    await send(owner, { email: 'failed-send@example.com', role: 'RECRUITER' });
    // Bodies the server rejects before reading them properly.
    const raw = (body) =>
      request(ctx.app)
        .post(`${INVITES}/preview`)
        .set('Content-Type', 'application/json')
        .set('Cookie', `pw_csrf=${person.client.cookie('pw_csrf')}`)
        .set('X-CSRF-Token', person.client.cookie('pw_csrf'))
        .send(body);
    const malformed = await raw(`{"token":"${token}"`);
    const oversized = await raw(JSON.stringify({ token, padding: 'x'.repeat(200_000) }));
    expect([malformed.status, oversized.status]).toEqual([400, 413]);
    // And a token put where it doesn't belong is rejected without being echoed.
    const misplaced = await person.client.post(`${INVITES}/preview`, { token, extra: true });
    expect(JSON.stringify(misplaced.body)).not.toContain(token);

    const logs = lines.join('');
    expect(logs).toContain('/api/invites/accept'); // the requests were logged
    expect(logs).not.toContain(token);
    expect(logs).not.toContain(sha256(token));
    expect(logs).not.toContain('grace@example.com');
    expect(logs).not.toContain('failed-send@example.com');
  });
});
