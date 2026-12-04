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

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

const ORGS = '/api/organizations';
const ADMIN = '/api/admin/organizations';

let ctx;
let admin;
beforeEach(async () => {
  ctx = buildTestApp();
  admin = await seedUser(ctx, { email: 'admin@proofwork.example', role: 'ADMIN' });
});

let counter = 0;
async function submitted(name = 'Acme Labs') {
  counter += 1;
  const owner = await seedUser(ctx, {
    email: `owner${counter}@acme.example`,
    fullName: 'Grace Hopper',
  });
  const res = await owner.client.post(ORGS, { name, website: 'https://acme.example' });
  expect(res.status).toBe(201);
  return { ...owner, orgId: res.body.data.organization.id };
}

const act = (orgId, action, body = {}) => admin.client.post(`${ADMIN}/${orgId}/${action}`, body);
const approve = (orgId, revision = 1) => act(orgId, 'approve', { revision });
const reject = (orgId, reason = 'Tell us more.', revision = 1) =>
  act(orgId, 'reject', { revision, reason });
const stored = (orgId) => Organization.findById(orgId).lean();
const orgJobs = () => ctx.emailQueue.jobs.filter((j) => j.template.startsWith('ORG_'));

describe('review list', () => {
  /** Rows written directly: the list needs more organizations than owners matter. */
  async function rows(n, { status = 'PENDING', submittedAt } = {}) {
    return Organization.create(
      Array.from({ length: n }, (_, i) => ({
        name: `${status} ${i}`,
        slug: `${status.toLowerCase()}-${i}-${new mongoose.Types.ObjectId()}`,
        status,
        submittedAt: submittedAt ?? new Date(2026, 0, i + 1),
      })),
    );
  }

  it('lists PENDING organizations by default, oldest submission first', async () => {
    await rows(3);
    await rows(2, { status: 'ACTIVE' });
    const res = await admin.client.get(ADMIN);
    expect(res.status).toBe(200);
    expect(res.body.data.map((o) => o.name)).toEqual(['PENDING 0', 'PENDING 1', 'PENDING 2']);
    expect(res.body.meta).toEqual({ nextCursor: null, limit: 20 });
    expect(Object.keys(res.body.data[0]).sort()).toEqual(
      ['createdAt', 'id', 'name', 'revision', 'slug', 'status', 'submittedAt', 'website'].sort(),
    );
  });

  it('filters by status', async () => {
    await rows(1);
    await rows(2, { status: 'SUSPENDED' });
    const res = await admin.client.get(`${ADMIN}?status=SUSPENDED`);
    expect(res.body.data.map((o) => o.status)).toEqual(['SUSPENDED', 'SUSPENDED']);
  });

  it.each([
    ['different submission times', undefined],
    ['identical submission times', new Date(2026, 0, 1)],
  ])('pages through every row exactly once with %s', async (_label, submittedAt) => {
    const created = await rows(7, { submittedAt });
    const seen = [];
    let cursor = '';
    let pages = 0;
    do {
      const res = await admin.client.get(`${ADMIN}?limit=3${cursor && `&cursor=${cursor}`}`);
      expect(res.status).toBe(200);
      seen.push(...res.body.data.map((o) => o.id));
      cursor = res.body.meta.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(created.map((o) => String(o._id)));
  });

  it('has no next page when the rows exactly fill one', async () => {
    await rows(3);
    const res = await admin.client.get(`${ADMIN}?limit=3`);
    expect(res.body.meta.nextCursor).toBeNull();
  });

  it('refuses an edited or made-up cursor', async () => {
    await rows(3);
    const { meta } = (await admin.client.get(`${ADMIN}?limit=1`)).body;
    const [body, signature] = meta.nextCursor.split('.');
    const forged = Buffer.from(
      JSON.stringify({ sortValue: '2000-01-01', _id: '0'.repeat(24) }),
    ).toString('base64url');
    for (const cursor of [
      `${forged}.${signature}`,
      `${body}.${signature.slice(0, -1)}`,
      `${body}.${signature}.extra`,
      body,
      'junk',
    ]) {
      const res = await admin.client.get(`${ADMIN}?cursor=${cursor}`);
      expect(res.status, cursor).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it.each(['status=DELETED', 'limit=0', 'limit=51', 'name=acme', 'status[$ne]=ACTIVE'])(
    'rejects the query %s',
    async (query) => {
      expect((await admin.client.get(`${ADMIN}?${query}`)).status).toBe(400);
    },
  );
});

describe('review detail', () => {
  it('shows the owners and the review history', async () => {
    const owner = await submitted();
    ctx.clock.advance(1000);
    await reject(owner.orgId, 'Add a description.');
    ctx.clock.advance(1000);
    await owner.client.patch(`${ORGS}/${owner.orgId}`, { description: 'We build compilers.' });
    await owner.client.post(`${ORGS}/${owner.orgId}/resubmit`, {});

    const res = await admin.client.get(`${ADMIN}/${owner.orgId}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: owner.orgId,
      status: 'PENDING',
      revision: 2,
      description: 'We build compilers.',
      owners: [
        {
          userId: owner.id,
          fullName: 'Grace Hopper',
          email: owner.user.email,
          emailVerified: true,
        },
      ],
    });
    expect(res.body.data.history.map((h) => [h.action, h.reason])).toEqual([
      ['ORG_CREATED', null],
      ['ORG_REJECTED', 'Add a description.'],
      ['ORG_RESUBMITTED', null],
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|membershipVersion|actorId/);
  });

  it('answers 404 for an unknown organization', async () => {
    const res = await admin.client.get(`${ADMIN}/${new mongoose.Types.ObjectId()}`);
    expect(res.status).toBe(404);
  });
});

describe('approve and reject', () => {
  it('approve activates, records the reviewer and emails the owner', async () => {
    const owner = await submitted();
    ctx.clock.advance(5000);
    const res = await approve(owner.orgId);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'ACTIVE', reviewNote: null });
    const org = await stored(owner.orgId);
    expect(String(org.reviewedBy)).toBe(admin.id);
    expect(org.reviewedAt).toEqual(ctx.clock.now());
    const audit = await AuditLog.findOne({ action: 'ORG_APPROVED' }).lean();
    expect(audit).toMatchObject({ role: 'ADMIN', details: { revision: 1 } });
    expect(String(audit.actorId)).toBe(admin.id);
    expect(orgJobs()).toEqual([{ template: 'ORG_APPROVED', userId: owner.id, orgId: owner.orgId }]);
  });

  it('reject stores the reason, which the owner sees, and emails the owner', async () => {
    const owner = await submitted();
    const res = await reject(owner.orgId, 'The website does not load.\nPlease check it.');

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('REJECTED');
    const mine = await owner.client.get(`${ORGS}/me`);
    expect(mine.body.data.organization).toMatchObject({
      status: 'REJECTED',
      reviewNote: 'The website does not load.\nPlease check it.',
    });
    expect(orgJobs()).toEqual([{ template: 'ORG_REJECTED', userId: owner.id, orgId: owner.orgId }]);
  });

  it.each([
    ['reject', {}],
    ['reject', { revision: 1 }],
    ['reject', { revision: 1, reason: '   ' }],
    ['reject', { revision: 1, reason: 'a'.repeat(501) }],
    ['reject', { reason: 'No revision.' }],
    ['approve', {}],
    ['approve', { revision: '1' }],
    ['approve', { revision: 1, status: 'ACTIVE' }],
  ])('%s refuses the body %j', async (action, body) => {
    const owner = await submitted();
    expect((await act(owner.orgId, action, body)).status).toBe(400);
    expect((await stored(owner.orgId)).status).toBe('PENDING');
    expect(orgJobs()).toHaveLength(0);
  });

  it.each(['approve', 'reject'])(
    '%s is refused when the organization changed since it was opened (P5-11)',
    async (action) => {
      const owner = await submitted('Honest Name');
      await owner.client.patch(`${ORGS}/${owner.orgId}`, { name: 'Famous Company' });

      const res = await act(owner.orgId, action, {
        revision: 1,
        ...(action === 'reject' && { reason: 'x' }),
      });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('STALE_REVIEW');
      expect((await stored(owner.orgId)).status).toBe('PENDING');
      expect(orgJobs()).toHaveLength(0);
      expect((await approve(owner.orgId, 2)).status).toBe(200);
    },
  );

  it('the decision stands if the email cannot be queued', async () => {
    const owner = await submitted();
    ctx.emailQueue.failNext = true;
    const res = await approve(owner.orgId);
    expect(res.status).toBe(200);
    expect((await stored(owner.orgId)).status).toBe('ACTIVE');
    expect(orgJobs()).toHaveLength(0);
  });
});

describe('suspend and reactivate (P5-3)', () => {
  it('suspends with a reason and reactivates, without emails', async () => {
    const owner = await submitted();
    await approve(owner.orgId);
    ctx.emailQueue.jobs.length = 0;

    const suspended = await act(owner.orgId, 'suspend', { reason: 'Reported for spam.' });
    expect(suspended.status).toBe(200);
    expect(suspended.body.data).toMatchObject({
      status: 'SUSPENDED',
      reviewNote: 'Reported for spam.',
    });
    expect((await owner.client.get(`${ORGS}/me`)).body.data.organization.reviewNote).toBe(
      'Reported for spam.',
    );

    const reactivated = await act(owner.orgId, 'reactivate');
    expect(reactivated.body.data).toMatchObject({ status: 'ACTIVE', reviewNote: null });
    expect(reactivated.body.data.history.map((h) => h.action)).toEqual([
      'ORG_CREATED',
      'ORG_APPROVED',
      'ORG_SUSPENDED',
      'ORG_REACTIVATED',
    ]);
    expect(orgJobs()).toHaveLength(0);
  });

  it('suspension needs a reason', async () => {
    const owner = await submitted();
    await approve(owner.orgId);
    expect((await act(owner.orgId, 'suspend', {})).status).toBe(400);
    expect((await stored(owner.orgId)).status).toBe('ACTIVE');
  });
});

describe('lifecycle', () => {
  const ALLOWED = {
    approve: 'PENDING',
    reject: 'PENDING',
    suspend: 'ACTIVE',
    reactivate: 'SUSPENDED',
  };
  const BODY = {
    approve: { revision: 1 },
    reject: { revision: 1, reason: 'r' },
    suspend: { reason: 'r' },
    reactivate: {},
  };
  const forbidden = Object.entries(ALLOWED).flatMap(([action, from]) =>
    ['PENDING', 'ACTIVE', 'REJECTED', 'SUSPENDED']
      .filter((status) => status !== from)
      .map((status) => [action, status]),
  );

  it.each(forbidden)('%s is refused for a %s organization', async (action, status) => {
    const owner = await submitted();
    await Organization.updateOne({ _id: owner.orgId }, { $set: { status } });
    const res = await act(owner.orgId, action, BODY[action]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect((await stored(owner.orgId)).status).toBe(status);
    expect(orgJobs()).toHaveLength(0);
  });

  it.each(Object.keys(ALLOWED))('%s answers 404 for an unknown organization', async (action) => {
    const res = await act(String(new mongoose.Types.ObjectId()), action, BODY[action]);
    expect(res.status).toBe(404);
  });
});

describe('concurrent review', () => {
  it('approve and reject at once: exactly one decision is made (5 rounds)', async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await submitted(`Round ${round}`);
      ctx.emailQueue.jobs.length = 0;
      const results = await Promise.all([approve(owner.orgId), reject(owner.orgId)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(
        await AuditLog.countDocuments({
          targetId: owner.orgId,
          action: { $in: ['ORG_APPROVED', 'ORG_REJECTED'] },
        }),
      ).toBe(1);
      expect(orgJobs()).toHaveLength(1);
    }
  });

  // The rounds below mostly let the approval win, so this forces the other order.
  it('interleaved: an approval waits for a rename in progress, then refuses it', async () => {
    const owner = await submitted('Reviewed');
    const original = Organization.findOneAndUpdate.bind(Organization);
    let approval;
    let finishedWhileOpen;
    vi.spyOn(Organization, 'findOneAndUpdate').mockImplementation((filter, update, options) => {
      if (!update.$set?.name) return original(filter, update, options);
      return {
        // The rename has written but not committed: now the admin approves.
        lean: async () => {
          const result = await original(filter, update, options).lean();
          let done = false;
          approval ??= approve(owner.orgId).then((res) => ((done = true), res));
          await new Promise((resolve) => setTimeout(resolve, 400));
          finishedWhileOpen ??= done;
          return result;
        },
      };
    });

    const edit = await owner.client.patch(`${ORGS}/${owner.orgId}`, { name: 'Swapped' });
    const decision = await approval;
    expect(finishedWhileOpen).toBe(false);
    expect(edit.status).toBe(200);
    expect(decision.body.error.code).toBe('STALE_REVIEW');
    expect(await stored(owner.orgId)).toMatchObject({ status: 'PENDING', name: 'Swapped' });
  });

  it('a rename racing the approval can never be approved unseen (10 rounds)', async () => {
    for (let round = 0; round < 10; round += 1) {
      ctx = buildTestApp();
      admin = await seedUser(ctx, { email: `race-admin${round}@proofwork.example`, role: 'ADMIN' });
      const owner = await submitted(`Reviewed ${round}`);
      const rename = () => owner.client.patch(`${ORGS}/${owner.orgId}`, { name: 'Swapped' });
      const [first, second] = await Promise.all(
        round % 2 ? [rename(), approve(owner.orgId)] : [approve(owner.orgId), rename()],
      );
      const [approval, edit] = round % 2 ? [second, first] : [first, second];
      const org = await stored(owner.orgId);

      if (org.status === 'ACTIVE') {
        // Approval won: it approved the name the admin saw, and the rename was refused.
        expect(org.name).toBe(`Reviewed ${round}`);
        expect(approval.status).toBe(200);
        expect(edit.body.error.code).toBe('ORG_FIELDS_LOCKED');
      } else {
        // Rename won: the approval of the old revision was refused.
        expect(org).toMatchObject({ status: 'PENDING', name: 'Swapped', revision: 2 });
        expect(edit.status).toBe(200);
        expect(approval.body.error.code).toBe('STALE_REVIEW');
      }
    }
  });
});
