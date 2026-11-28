import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { Organization, OrganizationMember } from '@proofwork/shared/models';
import { createAuthenticate } from '../../middleware/authenticate.js';
import { requireRole, requireVerified } from '../../middleware/authorize.js';
import { errorHandler } from '../../middleware/errorHandler.js';
import { requireActiveOrg } from '../../middleware/organization.js';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  disconnectTestDb,
  seedUser,
  silentLogger,
} from '../../test/helpers.js';

/** The gate candidate discovery will use (Phase 11), tested on a test-only route. */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

let ctx;
let app;
beforeEach(() => {
  ctx = buildTestApp();
  app = express();
  app.use(cookieParser());
  app.get(
    '/t/candidates',
    createAuthenticate({ env: ctx.env, clock: ctx.clock }),
    requireRole('EMPLOYER'),
    requireVerified,
    requireActiveOrg,
    (req, res) => res.json({ orgId: String(req.membership.orgId), role: req.membership.role }),
  );
  app.use(errorHandler(silentLogger));
});

const visit = (member, query = '') =>
  request(app)
    .get(`/t/candidates${query}`)
    .set('Cookie', `pw_at=${member.client.cookie('pw_at')}`);

async function memberOf(status, role = 'OWNER', email = 'm@acme.example') {
  const member = await seedUser(ctx, { email });
  const org = await Organization.create({
    name: 'Acme',
    slug: `acme-${member.id}`,
    status,
    submittedAt: new Date(),
  });
  await OrganizationMember.create({ orgId: org._id, userId: member.id, role });
  return { ...member, orgId: String(org._id) };
}

describe('requireActiveOrg', () => {
  it('refuses an employer without an organization', async () => {
    const res = await visit(await seedUser(ctx, { email: 'none@acme.example' }));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ORG_NOT_ACTIVE');
  });

  it.each(['PENDING', 'REJECTED', 'SUSPENDED'])('refuses a %s organization', async (status) => {
    const res = await visit(await memberOf(status));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ORG_NOT_ACTIVE');
  });

  it.each(['OWNER', 'RECRUITER'])('admits the %s of an ACTIVE organization', async (role) => {
    const member = await memberOf('ACTIVE', role);
    const res = await visit(member);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ orgId: member.orgId, role });
  });

  it('takes the organization from the membership, never from the request', async () => {
    const active = await memberOf('ACTIVE', 'OWNER', 'active@acme.example');
    const pending = await memberOf('PENDING', 'OWNER', 'pending@acme.example');
    const res = await visit(pending, `?orgId=${active.orgId}`);
    expect(res.status).toBe(403);
  });

  it('applies suspension and removal on the very next request', async () => {
    const member = await memberOf('ACTIVE');
    expect((await visit(member)).status).toBe(200);
    await Organization.updateOne({ _id: member.orgId }, { $set: { status: 'SUSPENDED' } });
    expect((await visit(member)).status).toBe(403);
    await Organization.updateOne({ _id: member.orgId }, { $set: { status: 'ACTIVE' } });
    await OrganizationMember.deleteOne({ userId: member.id });
    expect((await visit(member)).status).toBe(403);
  });
});
