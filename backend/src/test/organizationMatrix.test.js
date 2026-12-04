import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  Organization,
  OrganizationInvite,
  OrganizationMember,
  User,
} from '@proofwork/shared/models';
import { sha256 } from '@proofwork/shared/crypto';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  seedUser,
} from './helpers.js';

/**
 * Organization authorization matrix: every organization route × every relationship a
 * caller can have to the organization. Role alone is covered by authzMatrix.test.js.
 * Whenever the answer is an error, nothing in the database may have changed.
 */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const MEMBERS_OF_TARGET = [
  'owner', // owner of an ACTIVE organization
  'recruiter', // recruiter in it
  'otherOwner', // owner of a different ACTIVE organization
  'pendingOwner', // owners of their own organization in that status
  'rejectedOwner',
  'suspendedOwner',
];
const ACTORS = [...MEMBERS_OF_TARGET, 'student', 'admin', 'anonymous'];
const OWN_ORG_STATUS = {
  pendingOwner: 'PENDING',
  rejectedOwner: 'REJECTED',
  suspendedOwner: 'SUSPENDED',
};

const ORG = '/api/organizations/:org';
const EMPLOYER_ROUTES = [
  // [label, method, path, body, [owner, recruiter, otherOwner, pending, rejected, suspended]]
  [
    'read my organization',
    'get',
    '/api/organizations/me',
    undefined,
    [200, 200, 200, 200, 200, 200],
  ],
  ['edit the description', 'patch', ORG, { description: 'x' }, [200, 403, 404, 200, 200, 409]],
  ['rename', 'patch', ORG, { name: 'Renamed' }, [409, 403, 404, 200, 200, 409]],
  ['resubmit', 'post', `${ORG}/resubmit`, {}, [409, 403, 404, 409, 200, 409]],
  ['list members', 'get', `${ORG}/members`, undefined, [200, 200, 404, 200, 200, 200]],
  [
    'promote a member',
    'patch',
    `${ORG}/members/:member`,
    { role: 'OWNER' },
    [200, 403, 404, 403, 403, 403],
  ],
  ['remove a member', 'del', `${ORG}/members/:member`, undefined, [204, 403, 404, 204, 204, 204]],
  [
    'demote the only owner',
    'patch',
    `${ORG}/members/:owner`,
    { role: 'RECRUITER' },
    [409, 403, 404, 403, 403, 403],
  ],
  [
    'remove the only owner',
    'del',
    `${ORG}/members/:owner`,
    undefined,
    [409, 403, 404, 409, 409, 409],
  ],
  ['leave', 'del', `${ORG}/members/:self`, undefined, [409, 204, 404, 409, 409, 409]],
  ['list invitations', 'get', `${ORG}/invites`, undefined, [200, 403, 404, 200, 200, 200]],
  [
    'invite',
    'post',
    `${ORG}/invites`,
    { email: 'n@example.com', role: 'OWNER' },
    [201, 403, 404, 403, 403, 403],
  ],
  [
    'revoke an invitation',
    'del',
    `${ORG}/invites/:invite`,
    undefined,
    [204, 403, 404, 204, 204, 204],
  ],
];

/** An organization with an owner, a second member to act on, and a pending invitation. */
async function makeTarget(status) {
  const org = await Organization.create({
    name: `Target ${status}`,
    slug: `target-${status.toLowerCase()}`,
    status,
    submittedAt: new Date(),
  });
  const colleague = await User.create({
    email: `colleague-${status.toLowerCase()}@example.com`,
    passwordHash: 'unused',
    fullName: 'Colleague',
    role: 'EMPLOYER',
  });
  await OrganizationMember.create({ orgId: org._id, userId: colleague._id, role: 'RECRUITER' });
  const invite = await OrganizationInvite.create({
    orgId: org._id,
    email: 'invitee@example.com',
    role: 'RECRUITER',
    tokenHash: sha256(`invite-${status}`),
    expiresAt: new Date(Date.now() + 60_000),
  });
  return { orgId: String(org._id), member: String(colleague._id), invite: String(invite._id) };
}

/** The actor, their target organization, and its owner. */
async function arrange(actor) {
  const ctx = buildTestApp();
  const target = await makeTarget(OWN_ORG_STATUS[actor] ?? 'ACTIVE');
  const join = (orgId, userId, role) => OrganizationMember.create({ orgId, userId, role });

  let person;
  if (actor === 'anonymous') {
    person = { client: await createClient(ctx.app).init() };
  } else {
    const role = { student: 'STUDENT', admin: 'ADMIN' }[actor] ?? 'EMPLOYER';
    person = await seedUser(ctx, { email: 'actor@example.com', role });
  }

  if (actor === 'owner' || actor in OWN_ORG_STATUS) {
    await join(target.orgId, person.id, 'OWNER');
    target.owner = person.id;
  } else {
    const owner = await User.create({
      email: 'target-owner@example.com',
      passwordHash: 'unused',
      fullName: 'Target Owner',
      role: 'EMPLOYER',
    });
    await join(target.orgId, owner._id, 'OWNER');
    target.owner = String(owner._id);
  }
  if (actor === 'recruiter') await join(target.orgId, person.id, 'RECRUITER');
  if (actor === 'otherOwner') {
    const other = await makeTarget('SUSPENDED');
    // Give the outsider a real, ACTIVE organization of their own.
    await Organization.updateOne({ _id: other.orgId }, { $set: { status: 'ACTIVE' } });
    await join(other.orgId, person.id, 'OWNER');
    target.otherOrgId = other.orgId;
  }
  return { ctx, person, target };
}

async function snapshot() {
  const strip = ({ membershipVersion: _guard, ...doc }) => doc;
  const [orgs, members, invites] = await Promise.all([
    Organization.find().sort('_id').lean(),
    OrganizationMember.find().sort('_id').lean(),
    OrganizationInvite.find().sort('_id').lean(),
  ]);
  return JSON.stringify([orgs.map(strip), members, invites]);
}

async function call(person, method, path, body) {
  return person.client[method](path, body);
}

async function expectStatus({ person, method, path, body, expected }) {
  const before = await snapshot();
  const res = await call(person, method, path, body);
  expect(res.status, JSON.stringify(res.body)).toBe(expected);
  if (expected >= 400) expect(await snapshot()).toBe(before);
}

const fill = (path, { orgId, member, owner, invite }, self) =>
  path
    .replace(':org', orgId)
    .replace(':member', member)
    .replace(':owner', owner)
    .replace(':invite', invite)
    // Someone who isn't a member "leaving" names their own (absent) membership.
    .replace(':self', self ?? owner);

describe('organization authorization matrix', () => {
  for (const [label, method, path, body, statuses] of EMPLOYER_ROUTES) {
    const expected = Object.fromEntries(MEMBERS_OF_TARGET.map((actor, i) => [actor, statuses[i]]));
    Object.assign(expected, { student: 403, admin: 403, anonymous: 401 });

    for (const actor of ACTORS) {
      it(`${label} as ${actor} → ${expected[actor]}`, async () => {
        const { person, target } = await arrange(actor);
        await expectStatus({
          person,
          method,
          path: fill(path, target, person.id),
          body,
          expected: expected[actor],
        });
      });
    }
  }

  // Phase 12: the shortlist and notes need membership of THAT organization, ACTIVE.
  const PERSON = '0123456789abcdef01234567';
  const NOTES = `${ORG}/candidates/${PERSON}/notes`;
  const SHORTLIST = [
    // [label, method, path, body, what a member of an ACTIVE organization gets]
    ['list the shortlist', 'get', `${ORG}/saved-candidates`, undefined, 200],
    ['save a candidate', 'put', `${ORG}/saved-candidates/${PERSON}`, undefined, 404],
    ['remove a candidate', 'del', `${ORG}/saved-candidates/${PERSON}`, undefined, 204],
    ['read notes', 'get', NOTES, undefined, 404],
    ['add a note', 'post', NOTES, { body: 'x' }, 404],
    ['edit a note', 'patch', `${NOTES}/${PERSON}`, { body: 'x', revision: 1 }, 404],
    ['delete a note', 'del', `${NOTES}/${PERSON}`, undefined, 404],
  ];
  for (const [label, method, path, body, allowed] of SHORTLIST) {
    const byActor = {
      owner: allowed,
      recruiter: allowed,
      otherOwner: 404,
      student: 403,
      admin: 403,
      anonymous: 401,
    };
    for (const actor of ACTORS) {
      const expected = byActor[actor] ?? 403;
      it(`shortlist: ${label} as ${actor} → ${expected}`, async () => {
        const { person, target } = await arrange(actor);
        await expectStatus({
          person,
          method,
          path: fill(path, target, person.id),
          body,
          expected,
        });
      });
    }
  }

  // Candidate data: any member of an organization that is ACTIVE, and nobody else.
  const CANDIDATES = [
    // An unknown skill and an unknown candidate: only the caller who gets in learns that.
    ['search', '/api/candidates?skill=nothing', 400],
    ['view a candidate', '/api/candidates/0123456789abcdef01234567', 404],
    ['view a skill', '/api/candidates/0123456789abcdef01234567/skills/nothing', 404],
  ];
  for (const [label, path, allowed] of CANDIDATES) {
    for (const actor of ACTORS) {
      let expected = actor === 'anonymous' ? 401 : 403;
      if (['owner', 'recruiter', 'otherOwner'].includes(actor)) expected = allowed;
      it(`candidates: ${label} as ${actor} → ${expected}`, async () => {
        const { person } = await arrange(actor);
        await expectStatus({ person, method: 'get', path, expected });
      });
    }
  }

  // An owner naming their OWN organization but someone else's member or invitation.
  it.each([
    ['promote', 'patch', 'members/:member', { role: 'OWNER' }],
    ['remove', 'del', 'members/:member', undefined],
    ['remove the owner', 'del', 'members/:owner', undefined],
    ['revoke', 'del', 'invites/:invite', undefined],
  ])('cross-organization ids: %s → 404', async (_label, method, tail, body) => {
    const { person, target } = await arrange('otherOwner');
    const path = fill(`/api/organizations/${target.otherOrgId}/${tail}`, target);
    await expectStatus({ person, method, path, body, expected: 404 });
  });

  // No member of any organization can review it; an admin is not a member.
  const REVIEW = [
    ['approve', { revision: 1 }, 409],
    ['reject', { revision: 1, reason: 'r' }, 409],
    ['suspend', { reason: 'r' }, 200],
    ['reactivate', {}, 409],
  ];
  for (const [action, body, asAdmin] of REVIEW) {
    for (const actor of ACTORS) {
      const expected = actor === 'admin' ? asAdmin : actor === 'anonymous' ? 401 : 403;
      // For pendingOwner etc. the target is their own organization.
      it(`review: ${action} as ${actor} → ${expected}`, async () => {
        const { person, target } = await arrange(actor);
        await expectStatus({
          person,
          method: 'post',
          path: `/api/admin/organizations/${target.orgId}/${action}`,
          body,
          expected,
        });
      });
    }
  }
});
