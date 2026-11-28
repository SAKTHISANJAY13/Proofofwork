import { expect } from 'vitest';
import {
  Organization,
  OrganizationInvite,
  OrganizationMember,
  User,
} from '@proofwork/shared/models';
import { decodeKey32, openSealed } from '@proofwork/shared/crypto';
import { STRONG_PASSWORD, createClient, seedUser } from './helpers.js';

export { interleave } from './interleave.js';

/** Fixtures shared by the organization tests. */
export const ORGS = '/api/organizations';
export const INVITES = '/api/invites';

let sequence = 0;
const unique = () => (sequence += 1);

export const employer = (ctx, options = {}) =>
  seedUser(ctx, { email: `employer${unique()}@acme.example`, ...options });

/** Add an employer to an organization directly. */
export async function addMember(ctx, orgId, role = 'RECRUITER', options = {}) {
  const member = await employer(ctx, options);
  await OrganizationMember.create({ orgId, userId: member.id, role });
  return { ...member, orgId };
}

/** An organization in any status, with a signed-in OWNER. */
export async function makeOrg(ctx, { status = 'ACTIVE', name = 'Acme Labs', ...options } = {}) {
  const n = unique();
  const org = await Organization.create({
    name,
    slug: `org-${n}`,
    status,
    submittedAt: ctx.clock.now(),
  });
  const orgId = String(org._id);
  const owner = await addMember(ctx, orgId, 'OWNER', options);
  return { orgId, owner };
}

/** A fresh sign-in, for after the test clock has outrun the access token. */
export async function signInAgain(ctx, person) {
  const client = await createClient(ctx.app).init();
  const res = await client.post('/api/auth/login', {
    email: person.user.email,
    password: STRONG_PASSWORD,
  });
  expect(res.status).toBe(200);
  return { ...person, client };
}

/** The raw token inside the newest invitation email job. */
export function lastInviteToken(ctx) {
  const job = [...ctx.emailQueue.jobs].reverse().find((j) => j.template === 'ORG_INVITE');
  return job ? openSealed(decodeKey32(ctx.env.JOB_PAYLOAD_KEY), job.sealedToken) : null;
}

/** Invite an address through the API; returns the invitation id and its raw token. */
export async function invite(ctx, owner, email, role = 'RECRUITER') {
  const res = await owner.client.post(`${ORGS}/${owner.orgId}/invites`, { email, role });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.id, token: lastInviteToken(ctx) };
}

export const accept = (person, token) => person.client.post(`${INVITES}/accept`, { token });
export const deleteAccount = (person) =>
  person.client.del('/api/users/me', { password: STRONG_PASSWORD, confirm: 'DELETE' });

/** True of the database after anything: no orphans, no organization without an owner. */
export async function expectConsistentOrganizations() {
  const [orgs, members, users] = await Promise.all([
    Organization.find().lean(),
    OrganizationMember.find().lean(),
    User.find().select('_id').lean(),
  ]);
  const orgIds = new Set(orgs.map((o) => String(o._id)));
  const userIds = new Set(users.map((u) => String(u._id)));
  for (const member of members) {
    expect(orgIds.has(String(member.orgId)), 'member of a missing organization').toBe(true);
    expect(userIds.has(String(member.userId)), 'membership of a deleted user').toBe(true);
  }
  for (const org of orgs) {
    const owners = members.filter((m) => String(m.orgId) === String(org._id) && m.role === 'OWNER');
    expect(owners.length, `organization ${org.name} has no owner`).toBeGreaterThan(0);
  }
  const memberIds = members.map((m) => String(m.userId));
  expect(new Set(memberIds).size).toBe(memberIds.length);
}

export const membership = (userId) => OrganizationMember.findOne({ userId }).lean();
export const ownersOf = (orgId) => OrganizationMember.countDocuments({ orgId, role: 'OWNER' });
export const inviteStatus = async (id) => (await OrganizationInvite.findById(id).lean())?.status;
