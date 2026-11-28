import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { AuditLog, Organization, OrganizationMember } from '@proofwork/shared/models';
import { buildTestApp, clearDb, connectTestDb, disconnectTestDb } from '../../test/helpers.js';
import {
  ORGS,
  addMember,
  deleteAccount,
  expectConsistentOrganizations,
  invite,
  inviteStatus,
  makeOrg,
  membership,
  ownersOf,
} from '../../test/organizations.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

let ctx;
beforeEach(() => {
  ctx = buildTestApp();
});

const STATUSES = ['PENDING', 'ACTIVE', 'REJECTED', 'SUSPENDED'];
const url = (orgId, userId = '') => `${ORGS}/${orgId}/members${userId && `/${userId}`}`;
const list = (member, orgId = member.orgId) => member.client.get(url(orgId));
const changeRole = (actor, target, role, orgId = actor.orgId) =>
  actor.client.patch(url(orgId, target.id), { role });
const remove = (actor, target, orgId = actor.orgId) => actor.client.del(url(orgId, target.id));

describe('member list', () => {
  it('shows every member to owners and recruiters, with exactly these fields', async () => {
    const { orgId, owner } = await makeOrg(ctx, { fullName: 'Ada Owner' });
    const recruiter = await addMember(ctx, orgId, 'RECRUITER', { fullName: 'Rex Recruiter' });

    for (const viewer of [owner, recruiter]) {
      const res = await list(viewer);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([
        {
          userId: owner.id,
          fullName: 'Ada Owner',
          email: owner.user.email,
          role: 'OWNER',
          joinedAt: expect.any(String),
        },
        {
          userId: recruiter.id,
          fullName: 'Rex Recruiter',
          email: recruiter.user.email,
          role: 'RECRUITER',
          joinedAt: expect.any(String),
        },
      ]);
    }
  });

  it.each(STATUSES)('is available to members while %s', async (status) => {
    const { owner } = await makeOrg(ctx, { status });
    expect((await list(owner)).status).toBe(200);
  });

  it('is invisible to other organizations', async () => {
    const mine = await makeOrg(ctx);
    const theirs = await makeOrg(ctx, { name: 'Rival' });
    const res = await list(theirs.owner, mine.orgId);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain(mine.owner.user.email);
  });
});

describe('changing a role', () => {
  it('an owner promotes and demotes, and each change is audited', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const colleague = await addMember(ctx, orgId);

    const up = await changeRole(owner, colleague, 'OWNER');
    expect(up.status).toBe(200);
    expect(up.body.data).toMatchObject({ userId: colleague.id, role: 'OWNER' });
    const down = await changeRole(owner, colleague, 'RECRUITER');
    expect(down.body.data.role).toBe('RECRUITER');

    const entries = await AuditLog.find({ action: 'ORG_MEMBER_ROLE_CHANGED' }).sort('_id').lean();
    expect(entries.map((e) => e.details)).toEqual([
      { from: 'RECRUITER', to: 'OWNER' },
      { from: 'OWNER', to: 'RECRUITER' },
    ]);
    expect(String(entries[0].actorId)).toBe(owner.id);
    expect(String(entries[0].subjectId)).toBe(colleague.id);
    expect(JSON.stringify(entries)).not.toContain('@');
  });

  it('setting the current role changes nothing', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const colleague = await addMember(ctx, orgId);
    expect((await changeRole(owner, colleague, 'RECRUITER')).status).toBe(200);
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it('the last owner cannot be demoted', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    await addMember(ctx, orgId);
    const res = await changeRole(owner, owner, 'RECRUITER');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LAST_OWNER');
    expect(await ownersOf(orgId)).toBe(1);
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it('an owner may step down once there is another, and loses owner powers at once', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const second = await addMember(ctx, orgId, 'OWNER');
    expect((await changeRole(owner, owner, 'RECRUITER')).status).toBe(200);
    expect((await changeRole(owner, second, 'RECRUITER')).status).toBe(403);
    expect(await ownersOf(orgId)).toBe(1);
  });

  it('demoting an owner revokes the invitations they sent, and only theirs (P5-9)', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const second = await addMember(ctx, orgId, 'OWNER');
    const mine = await invite(ctx, owner, 'one@example.com');
    const theirs = await invite(ctx, second, 'two@example.com', 'OWNER');

    await changeRole(owner, second, 'RECRUITER');
    expect(await inviteStatus(theirs.id)).toBe('REVOKED');
    expect(await inviteStatus(mine.id)).toBe('PENDING');
  });

  it.each(['PENDING', 'REJECTED', 'SUSPENDED'])(
    'is refused while the organization is %s (P5-10)',
    async (status) => {
      const { orgId, owner } = await makeOrg(ctx, { status });
      const colleague = await addMember(ctx, orgId);
      const res = await changeRole(owner, colleague, 'OWNER');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ORG_NOT_ACTIVE');
      expect((await membership(colleague.id)).role).toBe('RECRUITER');
    },
  );

  it('a recruiter cannot change anyone, including themselves', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const recruiter = await addMember(ctx, orgId);
    for (const [target, role] of [
      [recruiter, 'OWNER'],
      [owner, 'RECRUITER'],
    ]) {
      const res = await changeRole(recruiter, target, role);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
    expect((await membership(recruiter.id)).role).toBe('RECRUITER');
  });

  it('never reaches into another organization', async () => {
    const mine = await makeOrg(ctx);
    const theirs = await makeOrg(ctx, { name: 'Rival' });
    const target = await addMember(ctx, theirs.orgId);

    // Through my organization id: they are not my member.
    expect((await changeRole(mine.owner, target, 'OWNER')).status).toBe(404);
    // Through their organization id: it is not my organization.
    expect((await changeRole(mine.owner, target, 'OWNER', theirs.orgId)).status).toBe(404);
    expect((await membership(target.id)).role).toBe('RECRUITER');
  });

  it.each([{}, { role: 'ADMIN' }, { role: 'OWNER', orgId: 'x' }, { role: null }])(
    'rejects the body %j',
    async (body) => {
      const { orgId, owner } = await makeOrg(ctx);
      const colleague = await addMember(ctx, orgId);
      expect((await owner.client.patch(url(orgId, colleague.id), body)).status).toBe(400);
    },
  );

  it('answers 404 for someone who is not a member', async () => {
    const { owner } = await makeOrg(ctx);
    const res = await changeRole(owner, { id: String(new mongoose.Types.ObjectId()) }, 'OWNER');
    expect(res.status).toBe(404);
  });
});

describe('removing and leaving', () => {
  it('a removed recruiter loses access immediately and can join elsewhere', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const recruiter = await addMember(ctx, orgId);

    expect((await remove(owner, recruiter)).status).toBe(204);
    expect(await membership(recruiter.id)).toBeNull();
    expect((await list(recruiter)).status).toBe(404);
    expect((await recruiter.client.get(`${ORGS}/me`)).body.data).toBeNull();
    expect((await recruiter.client.post(ORGS, { name: 'My Own' })).status).toBe(201);

    const audit = await AuditLog.findOne({ action: 'ORG_MEMBER_REMOVED' }).lean();
    expect(audit.details).toEqual({ left: false });
    expect(String(audit.subjectId)).toBe(recruiter.id);
  });

  it.each(STATUSES)('a recruiter can leave while %s', async (status) => {
    const { orgId } = await makeOrg(ctx, { status });
    const recruiter = await addMember(ctx, orgId);
    expect((await remove(recruiter, recruiter)).status).toBe(204);
    expect((await AuditLog.findOne().lean()).details).toEqual({ left: true });
  });

  it.each(STATUSES)('an owner can remove a member while %s', async (status) => {
    const { orgId, owner } = await makeOrg(ctx, { status });
    const recruiter = await addMember(ctx, orgId);
    expect((await remove(owner, recruiter)).status).toBe(204);
  });

  it('the last owner cannot leave, with or without colleagues (P5-8)', async () => {
    const alone = await makeOrg(ctx);
    const crowded = await makeOrg(ctx, { name: 'Crowded' });
    await addMember(ctx, crowded.orgId);
    for (const { owner, orgId } of [alone, crowded]) {
      const res = await remove(owner, owner);
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({
        code: 'LAST_OWNER',
        message: 'Make another member an owner first.',
      });
      expect(await ownersOf(orgId)).toBe(1);
    }
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it('one of two owners can leave, taking their invitations with them (P5-9)', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const second = await addMember(ctx, orgId, 'OWNER');
    const sent = await invite(ctx, second, 'later@example.com', 'OWNER');
    expect((await remove(second, second)).status).toBe(204);
    expect(await inviteStatus(sent.id)).toBe('REVOKED');
    expect(await ownersOf(orgId)).toBe(1);
    expect(String((await membership(owner.id)).orgId)).toBe(orgId);
  });

  it('a recruiter cannot remove anyone else', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const recruiter = await addMember(ctx, orgId);
    const other = await addMember(ctx, orgId);
    for (const target of [owner, other]) {
      expect((await remove(recruiter, target)).status).toBe(403);
    }
    expect(await OrganizationMember.countDocuments({ orgId })).toBe(3);
  });

  it('never reaches into another organization', async () => {
    const mine = await makeOrg(ctx);
    const theirs = await makeOrg(ctx, { name: 'Rival' });
    const target = await addMember(ctx, theirs.orgId);

    expect((await remove(mine.owner, target)).status).toBe(404);
    expect((await remove(mine.owner, target, theirs.orgId)).status).toBe(404);
    expect(String((await membership(target.id)).orgId)).toBe(theirs.orgId);
  });

  describe.each(['PENDING', 'REJECTED', 'SUSPENDED'])(
    'in a %s organization an owner can clear the way to delete their account',
    (status) => {
      const review = {
        reviewNote: status === 'PENDING' ? null : 'Reason for the status.',
        reviewedAt: status === 'PENDING' ? null : new Date(2026, 0, 1),
      };
      /** Everything about the organization except the internal concurrency counter. */
      const stored = async (orgId) => {
        const { membershipVersion: _guard, ...org } = await Organization.findById(orgId).lean();
        return org;
      };

      async function setup() {
        const { orgId, owner } = await makeOrg(ctx, { status });
        await Organization.updateOne({ _id: orgId }, { $set: review });
        const recruiter = await addMember(ctx, orgId);
        const coOwner = await addMember(ctx, orgId, 'OWNER');
        return { orgId, owner, recruiter, coOwner };
      }

      it('removes recruiters and co-owners without changing the organization', async () => {
        const { orgId, owner, recruiter, coOwner } = await setup();
        const before = await stored(orgId);

        expect((await remove(owner, recruiter)).status).toBe(204);
        expect((await remove(owner, coOwner)).status).toBe(204);

        expect(await stored(orgId)).toEqual(before); // same status, revision and review
        expect(await OrganizationMember.countDocuments({ orgId })).toBe(1);
        for (const removed of [recruiter, coOwner]) {
          expect((await list(removed, orgId)).status).toBe(404);
        }
      });

      it('then deletes the account, and the organization with it', async () => {
        const { orgId, owner, recruiter, coOwner } = await setup();
        await remove(owner, coOwner);

        const blocked = await deleteAccount(owner);
        expect(blocked.status).toBe(409);
        expect(blocked.body.error.code).toBe('LAST_OWNER');

        await remove(owner, recruiter);
        expect((await deleteAccount(owner)).status).toBe(204);
        expect(await Organization.countDocuments({ _id: orgId })).toBe(0);
        expect(await OrganizationMember.countDocuments({ orgId })).toBe(0);
        await expectConsistentOrganizations();
      });

      it('allows nothing else: no role change or invitation, and an owner must remain', async () => {
        const { orgId, owner, recruiter, coOwner } = await setup();
        const before = await stored(orgId);

        for (const [target, role] of [
          [recruiter, 'OWNER'],
          [coOwner, 'RECRUITER'],
        ]) {
          const res = await changeRole(owner, target, role);
          expect(res.body.error.code).toBe('ORG_NOT_ACTIVE');
        }
        const invited = await owner.client.post(`${ORGS}/${orgId}/invites`, {
          email: 'new@example.com',
          role: 'OWNER',
        });
        expect(invited.body.error.code).toBe('ORG_NOT_ACTIVE');

        // Recruiters and outsiders can't remove anyone here either.
        const outsider = await makeOrg(ctx, { name: 'Outsider' });
        expect((await remove(recruiter, coOwner)).status).toBe(403);
        expect((await remove(outsider.owner, recruiter, orgId)).status).toBe(404);

        await remove(owner, coOwner);
        const last = await remove(owner, owner);
        expect(last.status).toBe(409);
        expect(last.body.error.code).toBe('LAST_OWNER');

        expect(await stored(orgId)).toEqual(before);
        expect((await membership(recruiter.id)).role).toBe('RECRUITER');
        expect(await ownersOf(orgId)).toBe(1);
      });
    },
  );

  it('needs the CSRF header', async () => {
    const { orgId, owner } = await makeOrg(ctx);
    const recruiter = await addMember(ctx, orgId);
    const res = await owner.client.del(url(orgId, recruiter.id), undefined, { csrf: false });
    expect(res.body.error.code).toBe('CSRF_INVALID');
    expect(await membership(recruiter.id)).not.toBeNull();
  });
});
