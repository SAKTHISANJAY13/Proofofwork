import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AuditLog,
  Organization,
  OrganizationInvite,
  OrganizationMember,
} from '@proofwork/shared/models';
import {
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
  employer,
  interleave,
  invite,
  inviteStatus,
  makeOrg,
  membership,
  ownersOf,
} from '../../test/organizations.js';

/**
 * Races on membership, run against a real MongoDB replica set with real transactions.
 * Two kinds of test:
 *   - "rounds": fire both requests together many times and check the invariants;
 *   - "interleaved": pause one transaction just before it commits and start the other,
 *     which forces the dangerous ordering every time instead of hoping to hit it.
 */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

const ROUNDS = 8;
let ctx;
beforeEach(() => {
  ctx = buildTestApp();
});

const memberUrl = (orgId, id) => `${ORGS}/${orgId}/members/${id}`;
const demote = (actor, target) =>
  actor.client.patch(memberUrl(actor.orgId, target.id), { role: 'RECRUITER' });
const remove = (actor, target) => actor.client.del(memberUrl(actor.orgId, target.id));
const leave = (member) => remove(member, member);
const revoke = (owner, id) => owner.client.del(`${ORGS}/${owner.orgId}/invites/${id}`);

async function twoOwners() {
  ctx = buildTestApp(); // fresh rate limiters for every round
  const { orgId, owner } = await makeOrg(ctx);
  const second = await addMember(ctx, orgId, 'OWNER');
  return { orgId, a: owner, b: second };
}

describe('the last owner survives every race', () => {
  const cases = [
    ['two owners demote each other', (a, b) => [demote(a, b), demote(b, a)], [200, 403]],
    ['two owners demote themselves', (a, b) => [demote(a, a), demote(b, b)], [200, 409]],
    ['two owners remove each other', (a, b) => [remove(a, b), remove(b, a)], [204, 404]],
    ['two owners leave', (a, b) => [leave(a), leave(b)], [204, 409]],
  ];

  it.each(cases)(`%s: exactly one succeeds (${ROUNDS} rounds)`, async (_label, race, expected) => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { orgId, a, b } = await twoOwners();
      const results = await Promise.all(race(a, b));
      expect(results.map((r) => r.status).sort()).toEqual(expected);
      expect(await ownersOf(orgId)).toBe(1);
    }
  });

  it(`one owner leaves while the other steps down: one owner remains (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { orgId, a, b } = await twoOwners();
      const results = await Promise.all([leave(a), demote(b, b)]);
      expect(results.filter((r) => r.status < 300)).toHaveLength(1);
      expect(await ownersOf(orgId)).toBe(1);
    }
  });

  it('interleaved: a demotion cannot slip past another that is about to commit', async () => {
    const { orgId, a, b } = await twoOwners();
    const outcome = await interleave(
      AuditLog,
      'create',
      () => demote(a, b),
      () => demote(b, a),
    );
    expect(outcome.finishedWhileOpen).toBe(false);
    expect([outcome.first.status, outcome.second.status]).toEqual([200, 403]);
    expect(await ownersOf(orgId)).toBe(1);
  });

  it('interleaved: two owners leaving cannot both count the other', async () => {
    const { orgId, a, b } = await twoOwners();
    const outcome = await interleave(
      AuditLog,
      'create',
      () => leave(a),
      () => leave(b),
    );
    expect(outcome.finishedWhileOpen).toBe(false);
    expect([outcome.first.status, outcome.second.status]).toEqual([204, 409]);
    expect(await ownersOf(orgId)).toBe(1);
  });
});

describe('invitations under concurrency', () => {
  async function invited() {
    ctx = buildTestApp();
    const { orgId, owner } = await makeOrg(ctx);
    const person = await employer(ctx);
    const sent = await invite(ctx, owner, person.user.email);
    return { orgId, owner, person, ...sent };
  }

  it(`the same invitation accepted twice at once joins once (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { person, token } = await invited();
      const results = await Promise.all([accept(person, token), accept(person, token)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
      expect(await OrganizationMember.countDocuments({ userId: person.id })).toBe(1);
    }
  });

  it(`accept against revoke: either joined, or revoked and not joined (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { owner, person, id, token } = await invited();
      const [accepted, revoked] = await Promise.all([accept(person, token), revoke(owner, id)]);
      const joined = Boolean(await membership(person.id));
      expect(await inviteStatus(id)).toBe(joined ? 'ACCEPTED' : 'REVOKED');
      expect([accepted.status, revoked.status]).toEqual(joined ? [200, 404] : [400, 204]);
    }
  });

  it(`one person accepting two organizations joins exactly one (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const first = await invited();
      const other = await makeOrg(ctx, { name: 'Other' });
      const second = await invite(ctx, other.owner, first.person.user.email);
      const results = await Promise.all([
        accept(first.person, first.token),
        accept(first.person, second.token),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await OrganizationMember.countDocuments({ userId: first.person.id })).toBe(1);
      const statuses = [await inviteStatus(first.id), await inviteStatus(second.id)];
      expect(statuses.sort()).toEqual(['ACCEPTED', 'PENDING']);
    }
  });

  it(`inviting again while the person accepts never leaves a spare invitation (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { orgId, owner, person, token } = await invited();
      const [accepted, again] = await Promise.all([
        accept(person, token),
        owner.client.post(`${ORGS}/${orgId}/invites`, {
          email: person.user.email,
          role: 'OWNER',
        }),
      ]);
      expect(accepted.status).toBe(200);
      expect(again.status).toBe(409);
      expect(['ALREADY_MEMBER', 'INVITE_EXISTS']).toContain(again.body.error.code);
      expect(await OrganizationInvite.countDocuments({ orgId, status: 'PENDING' })).toBe(0);
      expect((await membership(person.id)).role).toBe('RECRUITER');
    }
  });

  it('interleaved: a suspension cannot land between the status check and the join', async () => {
    const { orgId, person, token } = await invited();
    const admin = await seedUser(ctx, { email: 'admin@proofwork.example', role: 'ADMIN' });
    const outcome = await interleave(
      AuditLog,
      'create',
      () => accept(person, token),
      () => admin.client.post(`/api/admin/organizations/${orgId}/suspend`, { reason: 'Stop.' }),
    );
    expect(outcome.finishedWhileOpen).toBe(false);
    expect([outcome.first.status, outcome.second.status]).toEqual([200, 200]);
    expect((await Organization.findById(orgId).lean()).status).toBe('SUSPENDED');
  });

  it('interleaved: removing an owner waits for their invitation, then revokes it', async () => {
    const { orgId, a, b } = await twoOwners();
    const outcome = await interleave(
      OrganizationInvite,
      'create',
      () =>
        b.client.post(`${ORGS}/${orgId}/invites`, {
          email: 'back-door@example.com',
          role: 'OWNER',
        }),
      () => remove(a, b),
    );
    expect(outcome.finishedWhileOpen).toBe(false);
    expect([outcome.first.status, outcome.second.status]).toEqual([201, 204]);
    expect(await OrganizationInvite.countDocuments({ orgId, status: 'PENDING' })).toBe(0);
  });

  it(`inviting while being removed never leaves a live invitation (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { orgId, a, b } = await twoOwners();
      const [sent, removed] = await Promise.all([
        b.client.post(`${ORGS}/${orgId}/invites`, {
          email: `door${round}@example.com`,
          role: 'OWNER',
        }),
        remove(a, b),
      ]);
      expect(removed.status).toBe(204);
      expect([201, 404]).toContain(sent.status);
      expect(await OrganizationInvite.countDocuments({ orgId, status: 'PENDING' })).toBe(0);
    }
  });
});
