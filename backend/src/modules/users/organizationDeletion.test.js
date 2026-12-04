import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import {
  AuditLog,
  CandidateNote,
  SavedCandidate,
  Organization,
  OrganizationInvite,
  OrganizationMember,
  Session,
  User,
} from '@proofwork/shared/models';
import { sha256 } from '@proofwork/shared/crypto';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';
import {
  ORGS,
  accept,
  addMember,
  deleteAccount,
  employer,
  expectConsistentOrganizations,
  interleave,
  invite,
  inviteStatus,
  makeOrg,
  membership,
  ownersOf,
} from '../../test/organizations.js';
import { outcomeOf } from '../../test/interleave.js';
import { createAccountDeletionService } from './accountDeletion.service.js';

/** What account deletion does to organization data (P5-7), including under races. */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

const ROUNDS = 8;
let ctx;
beforeEach(() => {
  ctx = buildTestApp();
});

/** Every document in every collection, as one string. */
async function dumpDatabase() {
  const collections = await mongoose.connection.db.listCollections().toArray();
  const out = [];
  for (const { name } of collections) {
    out.push(JSON.stringify(await mongoose.connection.db.collection(name).find().toArray()));
  }
  return out.join('\n');
}

async function expectNoTrace(person) {
  const dump = await dumpDatabase();
  expect(dump).not.toContain(person.id);
  expect(dump.toLowerCase()).not.toContain(person.user.email);
}

/** A shortlist entry and a note that `memberId` made for the organization. */
async function shortlisted(orgId, memberId) {
  const about = { orgId, studentId: new mongoose.Types.ObjectId(), createdAt: new Date() };
  await SavedCandidate.create({ ...about, savedBy: memberId });
  await CandidateNote.create({ ...about, authorId: memberId, body: 'A private note' });
}

const memberUrl = (orgId, id) => `${ORGS}/${orgId}/members/${id}`;
const leave = (member) => member.client.del(memberUrl(member.orgId, member.id));
const demote = (actor, target) =>
  actor.client.patch(memberUrl(actor.orgId, target.id), { role: 'RECRUITER' });

describe('deleting an employer account', () => {
  it('the only member takes the organization and its invitations with them', async () => {
    // The person creates an organization through the API, so it is audited under them.
    const person = await employer(ctx, { email: 'solo@acme.example' });
    const created = await person.client.post(ORGS, { name: 'Solo Ventures' });
    const orgId = created.body.data.organization.id;
    await Organization.updateOne({ _id: orgId }, { $set: { status: 'ACTIVE' } });
    const owner = { ...person, orgId };
    await invite(ctx, owner, 'pending@example.com');
    // Another organization has invited them.
    const rival = await makeOrg(ctx, { name: 'Rival' });
    await invite(ctx, rival.owner, 'solo@acme.example');
    await invite(ctx, rival.owner, 'unrelated@example.com');
    await shortlisted(orgId, person.id);
    await shortlisted(rival.orgId, rival.owner.id);

    expect((await deleteAccount(person)).status).toBe(204);

    // The organization's shortlist and notes go with it; another's stay.
    expect(await SavedCandidate.countDocuments({ orgId })).toBe(0);
    expect(await CandidateNote.countDocuments({ orgId })).toBe(0);
    expect(await CandidateNote.countDocuments({ orgId: rival.orgId })).toBe(1);

    expect(await Organization.countDocuments({ _id: orgId })).toBe(0);
    expect(await OrganizationMember.countDocuments({ orgId })).toBe(0);
    expect(await OrganizationInvite.countDocuments({ orgId })).toBe(0);
    expect((await OrganizationInvite.find().lean()).map((i) => i.email)).toEqual([
      'unrelated@example.com',
    ]);
    await expectNoTrace(person);
    await expectConsistentOrganizations();

    // The trail says what happened, not who.
    const trail = await AuditLog.find({ targetId: orgId }).sort('_id').lean();
    expect(trail.map((e) => e.action)).toEqual(['ORG_CREATED', 'ORG_DELETED']);
    for (const entry of trail) {
      expect(entry).not.toHaveProperty('actorId');
      expect(entry).not.toHaveProperty('subjectId');
    }
  });

  it('a co-owner leaves the organization behind and is erased from it', async () => {
    const founder = await employer(ctx, { email: 'founder@acme.example' });
    const created = await founder.client.post(ORGS, { name: 'Shared' });
    const orgId = created.body.data.organization.id;
    await Organization.updateOne({ _id: orgId }, { $set: { status: 'ACTIVE' } });
    const asOwner = { ...founder, orgId };

    // The founder invites a colleague who joins, promotes them, and has one invite open.
    const colleague = await employer(ctx, { email: 'colleague@acme.example' });
    const first = await invite(ctx, asOwner, colleague.user.email, 'OWNER');
    expect((await accept(colleague, first.token)).status).toBe(200);
    const open = await invite(ctx, asOwner, 'open@example.com');
    const theirs = await invite(ctx, { ...colleague, orgId }, 'keep@example.com');

    expect((await deleteAccount(founder)).status).toBe(204);

    expect(await Organization.findById(orgId).lean()).toMatchObject({
      name: 'Shared',
      createdBy: null,
    });
    expect(await ownersOf(orgId)).toBe(1);
    expect(await inviteStatus(open.id)).toBe('REVOKED');
    expect(await inviteStatus(theirs.id)).toBe('PENDING');
    // The invitation the colleague accepted no longer says who sent it.
    expect((await OrganizationInvite.findById(first.id).lean()).invitedBy).toBeNull();
    await expectNoTrace(founder);
    await expectConsistentOrganizations();
  });

  it('a recruiter is removed and every reference to them goes', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const person = await employer(ctx, { email: 'leaver@acme.example' });
    const sent = await invite(ctx, owner, person.user.email);
    expect((await accept(person, sent.token)).status).toBe(200);
    await shortlisted(orgId, person.id);

    expect((await deleteAccount(person)).status).toBe(204);

    // The records stay with the organization, without saying who made them.
    expect(await SavedCandidate.findOne().lean()).toMatchObject({ savedBy: null });
    expect(await CandidateNote.findOne().lean()).toMatchObject({ authorId: null });
    expect(await OrganizationMember.countDocuments({ orgId })).toBe(1);
    expect(await OrganizationInvite.countDocuments()).toBe(0); // it held their address
    await expectNoTrace(person);
    await expectConsistentOrganizations();
  });

  it('someone who was removed earlier leaves no trace either', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const person = await addMember(ctx, orgId, 'RECRUITER', { email: 'former@acme.example' });
    await owner.client.del(memberUrl(orgId, person.id));
    expect(await AuditLog.countDocuments({ subjectId: person.id })).toBe(1);

    expect((await deleteAccount(person)).status).toBe(204);
    await expectNoTrace(person);
    // The owner's own part of the record is kept.
    expect(await AuditLog.countDocuments({ actorId: owner.id })).toBe(1);
  });

  it('an employer who never joined an organization deletes as before', async () => {
    const person = await employer(ctx);
    expect((await deleteAccount(person)).status).toBe(204);
    await expectNoTrace(person);
  });

  it.each(['PENDING', 'ACTIVE', 'REJECTED', 'SUSPENDED'])(
    'refuses the only owner of a %s organization with other members, changing nothing',
    async (status) => {
      const { orgId, owner } = await makeOrg(ctx, { status });
      const recruiter = await addMember(ctx, orgId);

      const res = await deleteAccount(owner);
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({
        code: 'LAST_OWNER',
        message: expect.stringContaining('only owner'),
      });
      // Still signed in, nothing deleted.
      expect((await owner.client.get('/api/auth/me')).status).toBe(200);
      expect(await Session.countDocuments({ userId: owner.id, revokedAt: null })).toBe(1);
      expect(await User.countDocuments({ _id: owner.id })).toBe(1);
      expect(await OrganizationMember.countDocuments({ orgId })).toBe(2);
      expect(await AuditLog.countDocuments()).toBe(0);

      // Removing the others is possible in every status, so deletion always is.
      expect((await owner.client.del(memberUrl(orgId, recruiter.id))).status).toBe(204);
      expect((await deleteAccount(owner)).status).toBe(204);
      expect(await Organization.countDocuments()).toBe(0);
    },
  );

  it('works after handing ownership to someone else', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const heir = await addMember(ctx, orgId);
    await owner.client.patch(memberUrl(orgId, heir.id), { role: 'OWNER' });
    expect((await deleteAccount(owner)).status).toBe(204);
    expect((await membership(heir.id)).role).toBe('OWNER');
  });

  it('still needs the password: a wrong one changes nothing', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const res = await owner.client.del('/api/users/me', {
      password: 'not the right password',
      confirm: 'DELETE',
    });
    expect(res.status).toBe(401);
    expect(await OrganizationMember.countDocuments({ orgId })).toBe(1);
  });

  it('if the other owner steps down after the early check, the account is kept', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const second = await addMember(ctx, orgId, 'OWNER');
    // Between the check and the transaction: the other owner is demoted.
    const original = Session.updateMany.bind(Session);
    vi.spyOn(Session, 'updateMany').mockImplementationOnce(async (...args) => {
      await OrganizationMember.updateOne({ userId: second.id }, { $set: { role: 'RECRUITER' } });
      return original(...args);
    });

    const res = await deleteAccount(owner);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LAST_OWNER');
    expect(await User.countDocuments({ _id: owner.id })).toBe(1);
    expect(await ownersOf(orgId)).toBe(1);
    expect(await OrganizationMember.countDocuments({ orgId })).toBe(2);
    // Signing out happens first (Q6), so the owner has to sign in again.
    expect((await owner.client.get('/api/auth/me')).status).toBe(401);
  });
});

describe('account deletion under concurrency', () => {
  it(`two owners deleting at once: the organization keeps an owner (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      ctx = buildTestApp();
      const { orgId, owner } = await makeOrg(ctx);
      const second = await addMember(ctx, orgId, 'OWNER');
      await addMember(ctx, orgId);
      const results = await Promise.all([deleteAccount(owner), deleteAccount(second)]);
      expect(results.map((r) => r.status).sort()).toEqual([204, 409]);
      expect(await ownersOf(orgId)).toBe(1);
      await expectConsistentOrganizations();
    }
  });

  it(`the only two members deleting at once: the organization goes (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      ctx = buildTestApp();
      const { orgId, owner } = await makeOrg(ctx);
      const second = await addMember(ctx, orgId, 'OWNER');
      const results = await Promise.all([deleteAccount(owner), deleteAccount(second)]);
      expect(results.map((r) => r.status)).toEqual([204, 204]);
      expect(await Organization.countDocuments({ _id: orgId })).toBe(0);
      await expectConsistentOrganizations();
    }
  });

  it.each([
    ['leaves', (other) => leave(other)],
    ['steps down', (other) => demote(other, other)],
  ])(
    `an owner deletes while the other %s: one owner remains (${ROUNDS} rounds)`,
    async (_label, act) => {
      for (let round = 0; round < ROUNDS; round += 1) {
        ctx = buildTestApp();
        const { orgId, owner } = await makeOrg(ctx);
        const second = await addMember(ctx, orgId, 'OWNER');
        await addMember(ctx, orgId);
        const results = await Promise.all([deleteAccount(owner), act(second)]);
        expect(results.filter((r) => r.status < 300)).toHaveLength(1);
        expect(await ownersOf(orgId)).toBe(1);
        await expectConsistentOrganizations();
      }
    },
  );

  it.each(['RECRUITER', 'OWNER'])(
    `the only member deletes while a %s accepts: never orphaned (${ROUNDS} rounds)`,
    async (role) => {
      for (let round = 0; round < ROUNDS; round += 1) {
        ctx = buildTestApp();
        const { owner } = await makeOrg(ctx);
        const joiner = await employer(ctx);
        const sent = await invite(ctx, owner, joiner.user.email, role);
        await Promise.all([deleteAccount(owner), accept(joiner, sent.token)]);
        await expectConsistentOrganizations();
      }
    },
  );

  it(`the invitee deletes while accepting: no membership survives (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      ctx = buildTestApp();
      const { owner } = await makeOrg(ctx);
      const joiner = await employer(ctx);
      const sent = await invite(ctx, owner, joiner.user.email);
      const [deletion] = await Promise.all([deleteAccount(joiner), accept(joiner, sent.token)]);
      expect(deletion.status).toBe(204);
      await expectNoTrace(joiner);
      await expectConsistentOrganizations();
    }
  });

  it.each([
    ['the only member', 'OWNER', 'ORG_DELETED', 0],
    ['a recruiter', 'RECRUITER', 'ORG_MEMBER_REMOVED', 1],
  ])(
    '%s deleted twice at once: one succeeds, cleaned up and audited once',
    async (_label, role, action, organizationsLeft) => {
      const { orgId, owner } = await makeOrg(ctx);
      const person = role === 'OWNER' ? owner : await addMember(ctx, orgId);
      const service = createAccountDeletionService({ clock: ctx.clock });
      const remove = outcomeOf(() =>
        service.deleteAccount(person.id, { password: STRONG_PASSWORD }),
      );
      // The second starts while the first is in the middle of the organization cleanup.
      const run = await interleave(OrganizationMember, 'deleteOne', remove, remove, {
        after: true,
      });

      const errors = [run.first.error, run.second.error].filter(Boolean);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
      expect(await AuditLog.countDocuments({ action: 'ACCOUNT_DELETED' })).toBe(1);
      expect(await AuditLog.countDocuments({ action })).toBe(1);
      expect(await Organization.countDocuments()).toBe(organizationsLeft);
      await expectNoTrace(person);
      await expectConsistentOrganizations();
    },
  );

  // The rounds above rarely overlap (deletion verifies the password first), so these
  // force the overlap.
  it.each([
    ['leave', (other) => leave(other)],
    ['step down', (other) => demote(other, other)],
  ])(
    'interleaved: the other owner cannot %s while a deletion is in progress',
    async (_label, act) => {
      const { orgId, owner } = await makeOrg(ctx);
      const second = await addMember(ctx, orgId, 'OWNER');
      await addMember(ctx, orgId);
      const outcome = await interleave(
        AuditLog,
        'create',
        () => deleteAccount(owner),
        () => act(second),
      );
      expect(outcome.finishedWhileOpen).toBe(false);
      expect([outcome.first.status, outcome.second.status]).toEqual([204, 409]);
      expect(await ownersOf(orgId)).toBe(1);
      await expectConsistentOrganizations();
    },
  );

  it('interleaved: a recruiter joining first blocks the sole owner’s deletion', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const joiner = await employer(ctx);
    const sent = await invite(ctx, owner, joiner.user.email);
    const outcome = await interleave(
      AuditLog,
      'create',
      () => accept(joiner, sent.token),
      () => deleteAccount(owner),
    );
    expect(outcome.finishedWhileOpen).toBe(false);
    expect([outcome.first.status, outcome.second.status]).toEqual([200, 409]);
    expect(outcome.second.body.error.code).toBe('LAST_OWNER');
    expect(await OrganizationMember.countDocuments({ orgId })).toBe(2);
    await expectConsistentOrganizations();
  });

  it('interleaved: deletion waits for a join in progress, then removes it', async () => {
    const { owner } = await makeOrg(ctx);
    const joiner = await employer(ctx);
    const sent = await invite(ctx, owner, joiner.user.email);
    const outcome = await interleave(
      AuditLog,
      'create',
      () => accept(joiner, sent.token),
      () => deleteAccount(joiner),
    );
    expect(outcome.finishedWhileOpen).toBe(false);
    expect([outcome.first.status, outcome.second.status]).toEqual([200, 204]);
    await expectNoTrace(joiner);
    await expectConsistentOrganizations();
  });

  it('interleaved: deletion waits for an organization being created, then removes it', async () => {
    const person = await employer(ctx);
    const outcome = await interleave(
      AuditLog,
      'create',
      () => person.client.post(ORGS, { name: 'Last Minute' }),
      () => deleteAccount(person),
    );
    expect(outcome.finishedWhileOpen).toBe(false);
    expect([outcome.first.status, outcome.second.status]).toEqual([201, 204]);
    expect(await Organization.countDocuments()).toBe(0);
    await expectNoTrace(person);
  });

  it('interleaved: deletion waits for an invitation being sent, then erases the sender', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    await addMember(ctx, orgId, 'OWNER');
    const outcome = await interleave(
      OrganizationInvite,
      'create',
      () =>
        owner.client.post(`${ORGS}/${orgId}/invites`, {
          email: 'late@example.com',
          role: 'OWNER',
        }),
      () => deleteAccount(owner),
    );
    expect(outcome.finishedWhileOpen).toBe(false);
    expect([outcome.first.status, outcome.second.status]).toEqual([201, 204]);
    expect(await OrganizationInvite.countDocuments({ status: 'PENDING' })).toBe(0);
    await expectNoTrace(owner);
  });

  it('interleaved: a sole owner’s deletion blocks an accept, which then finds nothing', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const joiner = await employer(ctx);
    const sent = await invite(ctx, owner, joiner.user.email);
    const outcome = await interleave(
      Organization,
      'deleteOne',
      () => deleteAccount(owner),
      () => accept(joiner, sent.token),
    );
    expect(outcome.finishedWhileOpen).toBe(false);
    expect([outcome.first.status, outcome.second.status]).toEqual([204, 400]);
    expect(await OrganizationMember.countDocuments({ orgId })).toBe(0);
    await expectConsistentOrganizations();
  });

  it('an admin account still cannot be deleted through the API', async () => {
    const admin = await seedUser(ctx, { email: 'admin@proofwork.example', role: 'ADMIN' });
    expect((await deleteAccount(admin)).status).toBe(403);
  });

  it('keeps no token hash of a deleted organization’s invitations', async () => {
    const { owner } = await makeOrg(ctx);
    const sent = await invite(ctx, owner, 'someone@example.com');
    await deleteAccount(owner);
    expect(await dumpDatabase()).not.toContain(sha256(sent.token));
  });
});
