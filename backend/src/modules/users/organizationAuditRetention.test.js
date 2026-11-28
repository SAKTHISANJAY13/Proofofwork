import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { AuditLog, Organization } from '@proofwork/shared/models';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';
import { ORGS, addMember, deleteAccount, employer, interleave } from '../../test/organizations.js';
import { ACCOUNT_DELETION_STEPS } from './accountDeletion.service.js';

/**
 * What the audit trail keeps when an organization is permanently deleted: every
 * event, without the admin's free-text reasons.
 */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

const REJECTION = 'Grace Hopper gave a website that does not load.';
const SUSPENSION = 'Complaint naming Grace Hopper.';

let ctx;
let admin;
beforeEach(async () => {
  ctx = buildTestApp();
  admin = await seedUser(ctx, { email: 'admin@proofwork.example', role: 'ADMIN' });
});

const review = (orgId, action, body = {}) =>
  admin.client.post(`/api/admin/organizations/${orgId}/${action}`, body);

async function createOrg(name = 'Hopper Labs') {
  const owner = await employer(ctx);
  const res = await owner.client.post(ORGS, { name });
  expect(res.status).toBe(201);
  return { ...owner, orgId: res.body.data.organization.id };
}

/** Rejected with a reason, resubmitted, approved, suspended with a reason. */
async function reviewedOrg(name) {
  const owner = await createOrg(name);
  const { orgId } = owner;
  expect((await review(orgId, 'reject', { revision: 1, reason: REJECTION })).status).toBe(200);
  expect((await owner.client.post(`${ORGS}/${orgId}/resubmit`, {})).status).toBe(200);
  expect((await review(orgId, 'approve', { revision: 2 })).status).toBe(200);
  expect((await review(orgId, 'suspend', { reason: SUSPENSION })).status).toBe(200);
  return owner;
}

const trail = (orgId) => AuditLog.find({ targetId: orgId }).sort({ _id: 1 }).lean();

async function databaseText() {
  const collections = await mongoose.connection.db.listCollections().toArray();
  const out = [];
  for (const { name } of collections) {
    out.push(JSON.stringify(await mongoose.connection.db.collection(name).find().toArray()));
  }
  return out.join('\n');
}

describe('deleting the organization erases review reasons', () => {
  it('keeps every event, time, actor and revision, and removes only the text', async () => {
    const owner = await reviewedOrg();
    const before = await trail(owner.orgId);
    expect((await deleteAccount(owner)).status).toBe(204);
    const after = await trail(owner.orgId);

    expect(after.map((e) => e.action)).toEqual([
      'ORG_CREATED',
      'ORG_REJECTED',
      'ORG_RESUBMITTED',
      'ORG_APPROVED',
      'ORG_SUSPENDED',
      'ORG_DELETED',
    ]);
    for (const [i, old] of before.entries()) {
      expect(after[i]).toMatchObject({
        _id: old._id,
        action: old.action,
        at: old.at,
        role: old.role,
        targetType: 'ORGANIZATION',
        targetId: old.targetId,
      });
    }
    expect(after[1].details).toEqual({ revision: 1, reasonRedacted: true });
    expect(after[3].details).toEqual({ revision: 2 }); // never had a reason: not marked
    expect(after[4].details).toEqual({ revision: 2, reasonRedacted: true });
    // The admin who decided stays named; the deleted owner does not.
    expect(String(after[1].actorId)).toBe(admin.id);
    expect(String(after[4].actorId)).toBe(admin.id);
    expect(after[0]).not.toHaveProperty('actorId');

    const text = await databaseText();
    expect(text).not.toContain('Grace Hopper');
    expect(text).not.toContain(owner.id);
    expect(text).not.toContain(owner.user.email);
  });

  it('leaves other organizations’ reasons alone', async () => {
    const gone = await reviewedOrg('Gone');
    const kept = await createOrg('Kept');
    await review(kept.orgId, 'reject', { revision: 1, reason: 'Keep this reason.' });

    await deleteAccount(gone);

    const rejected = (await trail(kept.orgId)).find((e) => e.action === 'ORG_REJECTED');
    expect(rejected.details).toEqual({ revision: 1, reason: 'Keep this reason.' });
    expect((await Organization.findById(kept.orgId).lean()).reviewNote).toBe('Keep this reason.');
  });

  it('keeps the reasons while the organization still exists', async () => {
    const owner = await reviewedOrg();
    await addMember(ctx, owner.orgId, 'OWNER');
    expect((await deleteAccount(owner)).status).toBe(204);

    const entries = await trail(owner.orgId);
    expect(entries.find((e) => e.action === 'ORG_REJECTED').details.reason).toBe(REJECTION);
    expect(entries.find((e) => e.action === 'ORG_SUSPENDED').details.reason).toBe(SUSPENSION);
    expect((await Organization.findById(owner.orgId).lean()).reviewNote).toBe(SUSPENSION);
  });

  it('keeps the reasons if the deletion fails and rolls back', async () => {
    const failing = [
      ...ACCOUNT_DELETION_STEPS.slice(0, -1),
      {
        name: 'boom',
        run: async () => {
          throw new Error('simulated failure after the organization steps');
        },
      },
      ACCOUNT_DELETION_STEPS.at(-1),
    ];
    ctx = buildTestApp({ deletionSteps: failing });
    admin = await seedUser(ctx, { email: 'admin2@proofwork.example', role: 'ADMIN' });
    const owner = await reviewedOrg();

    expect((await deleteAccount(owner)).status).toBe(500);

    expect(await Organization.countDocuments({ _id: owner.orgId })).toBe(1);
    const entries = await trail(owner.orgId);
    expect(entries.map((e) => e.details?.reason).filter(Boolean)).toEqual([REJECTION, SUSPENSION]);
    expect(entries.some((e) => e.details?.reasonRedacted)).toBe(false);
  });

  it('a rejection committing as the account is deleted is redacted too', async () => {
    const owner = await createOrg();
    const run = await interleave(
      AuditLog,
      'create',
      () => review(owner.orgId, 'reject', { revision: 1, reason: REJECTION }),
      () => deleteAccount(owner),
    );
    expect(run.finishedWhileOpen).toBe(false);
    expect(run.second.status).toBe(204);

    const rejected = (await trail(owner.orgId)).find((e) => e.action === 'ORG_REJECTED');
    expect(rejected.details).toEqual({ revision: 1, reasonRedacted: true });
    expect(await databaseText()).not.toContain('Grace Hopper');
  });

  it('no reason can be added once the deletion is under way', async () => {
    const owner = await createOrg();
    await review(owner.orgId, 'approve', { revision: 1 });
    const run = await interleave(
      Organization,
      'deleteOne',
      () => deleteAccount(owner),
      () => review(owner.orgId, 'suspend', { reason: SUSPENSION }),
      { after: true },
    );
    expect(run.finishedWhileOpen).toBe(false);
    expect([run.first.status, run.second.status]).toEqual([204, 404]);
    expect(await databaseText()).not.toContain('Grace Hopper');
  });
});
