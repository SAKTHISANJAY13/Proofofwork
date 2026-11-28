import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { Organization, OrganizationInvite, OrganizationMember } from '@proofwork/shared/models';
import { clearDb, connectTestDb, disconnectTestDb } from './helpers.js';

/** The rules the database itself enforces, whatever the application does. */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const id = () => new mongoose.Types.ObjectId();
const DUPLICATE = { code: 11000 };
const org = (fields = {}) =>
  Organization.create({ name: 'Acme', slug: 'acme', submittedAt: new Date(), ...fields });
const inviteDoc = (fields = {}) =>
  OrganizationInvite.create({
    orgId: id(),
    email: 'a@example.com',
    role: 'RECRUITER',
    tokenHash: String(id()),
    expiresAt: new Date(),
    ...fields,
  });

describe('organizations', () => {
  it('start PENDING at revision 1', async () => {
    expect(await org()).toMatchObject({ status: 'PENDING', revision: 1, membershipVersion: 0 });
  });

  it('have unique slugs but not unique names', async () => {
    await org();
    await expect(org()).rejects.toMatchObject(DUPLICATE);
    await expect(org({ slug: 'acme-2' })).resolves.toBeTruthy();
  });

  it('never change their slug', async () => {
    const doc = await org();
    await expect(
      Organization.updateOne({ _id: doc._id }, { $set: { slug: 'other' } }),
    ).rejects.toThrow(/Immutable/);
  });

  it.each([{ status: 'DELETED' }, { name: 'A' }, { slug: 'Not A Slug' }])(
    'reject %j',
    async (fields) => {
      await expect(org(fields)).rejects.toThrow(/validation failed/i);
    },
  );
});

describe('organization members', () => {
  it('belong to at most one organization (D1)', async () => {
    const userId = id();
    await OrganizationMember.create({ orgId: id(), userId, role: 'OWNER' });
    await expect(
      OrganizationMember.create({ orgId: id(), userId, role: 'RECRUITER' }),
    ).rejects.toMatchObject(DUPLICATE);
  });

  it('cannot be moved to another organization or person', async () => {
    const member = await OrganizationMember.create({ orgId: id(), userId: id(), role: 'OWNER' });
    for (const change of [{ orgId: id() }, { userId: id() }]) {
      await expect(OrganizationMember.updateOne({ _id: member._id }, change)).rejects.toThrow(
        /Immutable/,
      );
    }
  });
});

describe('organization invites', () => {
  it('allow one PENDING invitation per address and organization', async () => {
    const orgId = id();
    await inviteDoc({ orgId });
    await expect(inviteDoc({ orgId })).rejects.toMatchObject(DUPLICATE);
    await expect(inviteDoc({ orgId: id() })).resolves.toBeTruthy();
    // Finished invitations don't count.
    for (const status of ['ACCEPTED', 'REVOKED', 'REVOKED', 'EXPIRED']) {
      await expect(inviteDoc({ orgId, status })).resolves.toBeTruthy();
    }
  });

  it('have unique token hashes', async () => {
    await inviteDoc({ tokenHash: 'same' });
    await expect(inviteDoc({ tokenHash: 'same' })).rejects.toMatchObject(DUPLICATE);
  });

  it('store addresses lowercased', async () => {
    expect((await inviteDoc({ email: 'Mixed@Example.COM' })).email).toBe('mixed@example.com');
  });

  it('are removed by the database 30 days after they expire', async () => {
    const indexes = await OrganizationInvite.collection.indexes();
    expect(indexes.find((i) => i.key.expiresAt)?.expireAfterSeconds).toBe(30 * 24 * 60 * 60);
  });

  it('never change who they are for or when they expire', async () => {
    const doc = await inviteDoc();
    for (const change of [
      { orgId: id() },
      { email: 'other@example.com' },
      { tokenHash: 'new' },
      { expiresAt: new Date(2099, 0, 1) },
    ]) {
      await expect(OrganizationInvite.updateOne({ _id: doc._id }, change)).rejects.toThrow(
        /Immutable/,
      );
    }
  });
});
