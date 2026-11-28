import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { AuditLog, Organization, OrganizationMember } from '@proofwork/shared/models';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const ORGS = '/api/organizations';
const VALID = { name: 'Acme Labs', website: 'https://acme.example', description: 'We hire.' };

let ctx;
beforeEach(() => {
  ctx = buildTestApp(); // fresh rate limiters
});

const employer = (email, options) => seedUser(ctx, { email, ...options });

async function ownerWithOrg({ email = 'owner@acme.example', status, body = VALID } = {}) {
  const owner = await employer(email);
  const res = await owner.client.post(ORGS, body);
  expect(res.status).toBe(201);
  const orgId = res.body.data.organization.id;
  if (status) await Organization.updateOne({ _id: orgId }, { $set: { status } });
  return { ...owner, orgId };
}

async function addRecruiter(orgId, email = 'recruiter@acme.example') {
  const recruiter = await employer(email);
  await OrganizationMember.create({ orgId, userId: recruiter.id, role: 'RECRUITER' });
  return recruiter;
}

const stored = (orgId) => Organization.findById(orgId).lean();

describe('creating an organization', () => {
  it('creates a PENDING organization whose creator is its OWNER', async () => {
    const owner = await employer('owner@acme.example');
    const res = await owner.client.post(ORGS, VALID);

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      data: {
        role: 'OWNER',
        organization: {
          id: expect.any(String),
          name: 'Acme Labs',
          slug: 'acme-labs',
          website: 'https://acme.example/',
          description: 'We hire.',
          status: 'PENDING',
          reviewNote: null,
          createdAt: expect.any(String),
        },
      },
    });

    const orgId = res.body.data.organization.id;
    const org = await stored(orgId);
    expect(org).toMatchObject({ revision: 1, status: 'PENDING' });
    expect(String(org.createdBy)).toBe(owner.id);
    expect(org.submittedAt).toEqual(ctx.clock.now());
    expect(await OrganizationMember.find().lean()).toEqual([
      expect.objectContaining({ role: 'OWNER' }),
    ]);

    const audit = await AuditLog.findOne({ action: 'ORG_CREATED' }).lean();
    expect(audit).toMatchObject({ role: 'EMPLOYER', targetType: 'ORGANIZATION' });
    expect(String(audit.actorId)).toBe(owner.id);
    expect(String(audit.targetId)).toBe(orgId);
    expect(JSON.stringify(audit)).not.toContain('@');
  });

  it('cleans the name, keeps only name required, and stores empty fields as null', async () => {
    const owner = await employer('owner@acme.example');
    const zeroWidth = String.fromCodePoint(0x200b);
    const res = await owner.client.post(ORGS, {
      name: `  Acme\u0007   La${zeroWidth}bs  `,
      website: '',
      description: '   ',
    });
    expect(res.status).toBe(201);
    expect(res.body.data.organization).toMatchObject({
      name: 'Acme Labs',
      website: null,
      description: null,
    });
  });

  it.each([
    ['no name', {}],
    ['a one-letter name', { name: 'A' }],
    ['a name of only invisible characters', { name: String.fromCodePoint(0x200b, 0x200b) }],
    ['a too long name', { name: 'a'.repeat(121) }],
    ['an http website', { name: 'Acme', website: 'http://acme.example' }],
    ['an IP address website', { name: 'Acme', website: 'https://127.0.0.1' }],
    ['a website with credentials', { name: 'Acme', website: 'https://u:p@acme.example' }],
    ['a script website', { name: 'Acme', website: 'javascript:alert(1)' }],
    ['a too long description', { name: 'Acme', description: 'a'.repeat(2001) }],
    ['a status', { name: 'Acme', status: 'ACTIVE' }],
    ['a slug', { name: 'Acme', slug: 'taken' }],
    ['an owner id', { name: 'Acme', createdBy: '0123456789abcdef01234567' }],
    ['a revision', { name: 'Acme', revision: 7 }],
  ])('rejects %s and writes nothing', async (_label, body) => {
    const owner = await employer('owner@acme.example');
    const res = await owner.client.post(ORGS, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(await Organization.countDocuments()).toBe(0);
    expect(await OrganizationMember.countDocuments()).toBe(0);
  });

  it('requires a verified email', async () => {
    const owner = await employer('owner@acme.example', { verified: false });
    const res = await owner.client.post(ORGS, VALID);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    expect(await Organization.countDocuments()).toBe(0);
  });

  it('allows one organization per employer', async () => {
    const owner = await ownerWithOrg();
    const res = await owner.client.post(ORGS, { name: 'Second' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_MEMBER');
    expect(await Organization.countDocuments()).toBe(1);
  });

  it('refuses a recruiter of another organization', async () => {
    const owner = await ownerWithOrg();
    const recruiter = await addRecruiter(owner.orgId);
    const res = await recruiter.client.post(ORGS, { name: 'Mine' });
    expect(res.body.error.code).toBe('ALREADY_MEMBER');
  });

  it('gives organizations with the same name different slugs', async () => {
    const first = await ownerWithOrg({ email: 'a@acme.example' });
    const second = await ownerWithOrg({ email: 'b@acme.example' });
    const slugs = [(await stored(first.orgId)).slug, (await stored(second.orgId)).slug];
    expect(slugs[0]).toBe('acme-labs');
    expect(slugs[1]).toMatch(/^acme-labs-[0-9a-f]{6}$/);
  });

  it('has a usable slug for a name without Latin characters', async () => {
    const owner = await ownerWithOrg({ body: { name: '株式会社' } });
    expect((await stored(owner.orgId)).slug).toBe('organization');
  });

  it('simultaneous requests from one employer create exactly one organization (5 rounds)', async () => {
    for (let round = 0; round < 5; round += 1) {
      ctx = buildTestApp();
      const owner = await employer(`race${round}@acme.example`);
      const results = await Promise.all(
        [1, 2, 3].map((i) => owner.client.post(ORGS, { name: `Race ${round}-${i}` })),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      expect(await OrganizationMember.countDocuments({ userId: owner.id })).toBe(1);
      expect(await Organization.countDocuments({ createdBy: owner.id })).toBe(1);
    }
  });

  it('simultaneous organizations with the same name all get their own slug', async () => {
    const owners = await Promise.all([1, 2, 3, 4].map((i) => employer(`same${i}@acme.example`)));
    const results = await Promise.all(owners.map((o) => o.client.post(ORGS, { name: 'Same' })));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.body.data.organization.slug)).size).toBe(4);
  });

  it('limits create and resubmit together to 5 an hour per user', async () => {
    const owner = await ownerWithOrg({ status: 'REJECTED' }); // 1
    for (let i = 0; i < 4; i += 1) {
      await Organization.updateOne({ _id: owner.orgId }, { $set: { status: 'REJECTED' } });
      expect((await owner.client.post(`${ORGS}/${owner.orgId}/resubmit`, {})).status).toBe(200);
    }
    const res = await owner.client.post(`${ORGS}/${owner.orgId}/resubmit`, {});
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect((await owner.client.post(ORGS, VALID)).status).toBe(429);

    // Another user has their own budget.
    const other = await employer('other@acme.example');
    expect((await other.client.post(ORGS, VALID)).status).toBe(201);
  });
});

describe('GET /organizations/me', () => {
  it('is null for an employer without an organization', async () => {
    const owner = await employer('owner@acme.example');
    const res = await owner.client.get(`${ORGS}/me`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: null });
  });

  it('shows each member their own organization and role only', async () => {
    const first = await ownerWithOrg({ email: 'a@acme.example' });
    const second = await ownerWithOrg({ email: 'b@other.example', body: { name: 'Other Co' } });
    const recruiter = await addRecruiter(first.orgId);

    expect((await first.client.get(`${ORGS}/me`)).body.data.organization.id).toBe(first.orgId);
    expect((await second.client.get(`${ORGS}/me`)).body.data.organization.name).toBe('Other Co');
    expect((await recruiter.client.get(`${ORGS}/me`)).body.data).toMatchObject({
      role: 'RECRUITER',
      organization: { id: first.orgId },
    });
  });

  it('never returns internal fields', async () => {
    const owner = await ownerWithOrg();
    const { organization } = (await owner.client.get(`${ORGS}/me`)).body.data;
    expect(Object.keys(organization).sort()).toEqual(
      ['createdAt', 'description', 'id', 'name', 'reviewNote', 'slug', 'status', 'website'].sort(),
    );
  });

  it.each([
    ['REJECTED', 'Add a website.'],
    ['SUSPENDED', 'Add a website.'],
    ['PENDING', null],
    ['ACTIVE', null],
  ])('shows the review note while %s: %s', async (status, expected) => {
    const owner = await ownerWithOrg();
    await Organization.updateOne(
      { _id: owner.orgId },
      { $set: { status, reviewNote: 'Add a website.' } },
    );
    const res = await owner.client.get(`${ORGS}/me`);
    expect(res.body.data.organization.reviewNote).toBe(expected);
  });
});

describe('editing an organization', () => {
  const patch = (member, orgId, body) => member.client.patch(`${ORGS}/${orgId}`, body);

  it.each(['PENDING', 'REJECTED'])(
    'while %s, name, website and description can change and the revision advances',
    async (status) => {
      const owner = await ownerWithOrg({ status });
      const res = await patch(owner, owner.orgId, {
        name: 'Acme Research',
        website: 'https://research.acme.example',
        description: null,
      });
      expect(res.status).toBe(200);
      expect(res.body.data.organization).toMatchObject({
        name: 'Acme Research',
        slug: 'acme-labs', // the slug never changes
        website: 'https://research.acme.example/',
        description: null,
        status,
      });
      expect((await stored(owner.orgId)).revision).toBe(2);
    },
  );

  it('a description-only change does not need a new review', async () => {
    const owner = await ownerWithOrg();
    expect((await patch(owner, owner.orgId, { description: 'New text' })).status).toBe(200);
    expect((await stored(owner.orgId)).revision).toBe(1);
  });

  it('after approval only the description can change', async () => {
    const owner = await ownerWithOrg({ status: 'ACTIVE' });

    for (const body of [
      { name: 'Impostor Inc' },
      { website: 'https://evil.example' },
      { website: null },
      { description: 'also this', name: 'Impostor Inc' },
    ]) {
      const res = await patch(owner, owner.orgId, body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.body.error.code).toBe('ORG_FIELDS_LOCKED');
    }
    expect(await stored(owner.orgId)).toMatchObject({
      name: 'Acme Labs',
      website: 'https://acme.example/',
      description: 'We hire.',
      revision: 1,
    });

    // Resending the current name and website is not a change.
    const res = await patch(owner, owner.orgId, {
      name: 'Acme Labs',
      website: 'https://acme.example',
      description: 'Now hiring.',
    });
    expect(res.status).toBe(200);
    expect(await stored(owner.orgId)).toMatchObject({ description: 'Now hiring.', revision: 1 });
  });

  it('a suspended organization is read-only', async () => {
    const owner = await ownerWithOrg({ status: 'SUSPENDED' });
    for (const body of [{ description: 'x' }, { name: 'New' }]) {
      const res = await patch(owner, owner.orgId, body);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('ORG_FIELDS_LOCKED');
    }
    expect((await stored(owner.orgId)).description).toBe('We hire.');
  });

  it.each([
    ['nothing', {}],
    ['a status', { status: 'ACTIVE' }],
    ['a slug', { slug: 'new' }],
    ['a review note', { reviewNote: 'fine' }],
    ['a null name', { name: null }],
  ])('rejects an update with %s', async (_label, body) => {
    const owner = await ownerWithOrg();
    expect((await patch(owner, owner.orgId, body)).status).toBe(400);
    expect((await stored(owner.orgId)).status).toBe('PENDING');
  });

  it('a recruiter cannot edit or resubmit', async () => {
    const owner = await ownerWithOrg({ status: 'REJECTED' });
    const recruiter = await addRecruiter(owner.orgId);
    const edit = await patch(recruiter, owner.orgId, { description: 'x' });
    const resubmit = await recruiter.client.post(`${ORGS}/${owner.orgId}/resubmit`, {});
    expect([edit.status, resubmit.status]).toEqual([403, 403]);
    expect(await stored(owner.orgId)).toMatchObject({
      status: 'REJECTED',
      description: 'We hire.',
    });
  });

  it('another organization’s owner, an outsider and an unknown id all get the same 404', async () => {
    const target = await ownerWithOrg({ email: 'a@acme.example', status: 'REJECTED' });
    const rival = await ownerWithOrg({ email: 'b@rival.example', body: { name: 'Rival' } });
    const outsider = await employer('c@nowhere.example');
    const unknown = String(new mongoose.Types.ObjectId());

    const responses = [
      await patch(rival, target.orgId, { description: 'hijack' }),
      await patch(outsider, target.orgId, { description: 'hijack' }),
      await patch(rival, unknown, { description: 'hijack' }),
      await patch(rival, target.orgId, { nonsense: true }), // 404 even with a bad body
      await rival.client.post(`${ORGS}/${target.orgId}/resubmit`, {}),
    ];
    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject({
        code: 'NOT_FOUND',
        message: 'Organization not found.',
      });
    }
    expect(await stored(target.orgId)).toMatchObject({
      status: 'REJECTED',
      description: 'We hire.',
    });
  });

  it('rejects a malformed organization id', async () => {
    const owner = await ownerWithOrg();
    expect((await patch(owner, 'not-an-id', { description: 'x' })).status).toBe(400);
  });

  it('needs the CSRF header', async () => {
    const owner = await ownerWithOrg();
    const res = await owner.client.patch(
      `${ORGS}/${owner.orgId}`,
      { description: 'x' },
      { csrf: false },
    );
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });
});

describe('resubmitting for review (P5-1)', () => {
  const resubmit = (member, orgId) => member.client.post(`${ORGS}/${orgId}/resubmit`, {});

  it('moves a rejected organization back to PENDING and clears the old decision', async () => {
    const owner = await ownerWithOrg();
    await Organization.updateOne(
      { _id: owner.orgId },
      { $set: { status: 'REJECTED', reviewNote: 'Add detail.', reviewedAt: new Date() } },
    );
    ctx.clock.advance(60_000);

    const res = await resubmit(owner, owner.orgId);
    expect(res.status).toBe(200);
    expect(res.body.data.organization).toMatchObject({ status: 'PENDING', reviewNote: null });
    expect(await stored(owner.orgId)).toMatchObject({
      revision: 2,
      reviewNote: null,
      reviewedAt: null,
      reviewedBy: null,
      submittedAt: ctx.clock.now(),
    });
    expect(await AuditLog.countDocuments({ action: 'ORG_RESUBMITTED' })).toBe(1);
  });

  it.each(['PENDING', 'ACTIVE', 'SUSPENDED'])('is refused while %s', async (status) => {
    const owner = await ownerWithOrg({ status });
    const res = await resubmit(owner, owner.orgId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect((await stored(owner.orgId)).status).toBe(status);
  });

  it('simultaneous resubmissions: one succeeds', async () => {
    const owner = await ownerWithOrg({ status: 'REJECTED' });
    const results = await Promise.all([resubmit(owner, owner.orgId), resubmit(owner, owner.orgId)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await stored(owner.orgId)).revision).toBe(2);
  });

  it('accepts no fields', async () => {
    const owner = await ownerWithOrg({ status: 'REJECTED' });
    const res = await owner.client.post(`${ORGS}/${owner.orgId}/resubmit`, { status: 'ACTIVE' });
    expect(res.status).toBe(400);
    expect((await stored(owner.orgId)).status).toBe('REJECTED');
  });
});
