import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import { User } from '@proofwork/shared/models';
import { createAuthenticate } from '../middleware/authenticate.js';
import { requireRole, requireVerified } from '../middleware/authorize.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { hashPassword } from '../lib/passwords.js';
import {
  STRONG_PASSWORD,
  buildTestApp,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
  silentLogger,
} from './helpers.js';

/**
 * Z-01: every route × every kind of caller → expected status.
 * Later phases add their routes to MATRIX; the test fails if an actor gets access it
 * shouldn't (or loses access it should have).
 */
const ACTORS = ['anonymous', 'unverifiedStudent', 'student', 'employer', 'admin', 'suspended'];

const NO_ID = '0123456789abcdef01234567';

/** A route one role may use (answering `status`); everyone else is turned away. */
const onlyFor = (role) => (status) => ({
  anonymous: 401,
  unverifiedStudent: 403,
  student: 403,
  employer: 403,
  admin: 403,
  suspended: 403,
  [role]: status,
});
/** A route every signed-in, active account may use. */
const signedIn = (status) => ({
  anonymous: 401,
  unverifiedStudent: status,
  student: status,
  employer: status,
  admin: status,
  suspended: 403,
});
const employerOnly = onlyFor('employer');
/** Any student, verified or not. */
const anyStudent = (status) => ({ ...onlyFor('student')(status), unverifiedStudent: status });
const adminOnly = onlyFor('admin');

const MATRIX = [
  // [method, path, body, { actor: expectedStatus }]
  [
    'get',
    '/api/auth/me',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 200,
      student: 200,
      employer: 200,
      admin: 200,
      suspended: 403,
    },
  ],
  [
    'post',
    '/api/auth/verify-email/resend',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 204,
      student: 409,
      employer: 409,
      admin: 409,
      suspended: 403,
    },
  ],
  // Invalid body: shows authentication runs before validation (401/403 before 400).
  [
    'post',
    '/api/auth/change-password',
    {},
    {
      anonymous: 401,
      unverifiedStudent: 400,
      student: 400,
      employer: 400,
      admin: 400,
      suspended: 403,
    },
  ],
  [
    'delete',
    '/api/users/me',
    {},
    {
      anonymous: 401,
      unverifiedStudent: 400,
      student: 400,
      employer: 400,
      admin: 400,
      suspended: 403,
    },
  ],
  // ---- Phase 4: skills (any signed-in user) ----
  [
    'get',
    '/api/skills',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 200,
      student: 200,
      employer: 200,
      admin: 200,
      suspended: 403,
    },
  ],
  [
    'get',
    '/api/skills/categories',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 200,
      student: 200,
      employer: 200,
      admin: 200,
      suspended: 403,
    },
  ],
  // ---- Phase 4: the student's own profile and claims (STUDENT only; role checked before validation) ----
  [
    'get',
    '/api/students/me/profile',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 200,
      student: 200,
      employer: 403,
      admin: 403,
      suspended: 403,
    },
  ],
  [
    'patch',
    '/api/students/me/profile',
    {},
    {
      anonymous: 401,
      unverifiedStudent: 400,
      student: 400,
      employer: 403,
      admin: 403,
      suspended: 403,
    },
  ],
  // ---- Phase 9: the student's own evidence ----
  ['get', '/api/evidence/me', undefined, anyStudent(200)],
  ['get', '/api/evidence/me/skills/nothing-here', undefined, anyStudent(404)],
  // ---- Phase 14: the student's own skill guidance ----
  ['get', '/api/insights/me', undefined, anyStudent(200)],
  // No provider in tests: a verified student gets 503, others are turned away first.
  ['post', '/api/insights/me/analysis', {}, onlyFor('student')(503)],
  ['delete', '/api/insights/me/analysis', undefined, anyStudent(204)],
  // ---- Phase 9: evidence administration ----
  ['get', '/api/admin/evidence', undefined, adminOnly(200)],
  ['get', `/api/admin/evidence/challenges/${NO_ID}/archive-impact`, undefined, adminOnly(404)],
  ['post', '/api/admin/evidence/recalculate', { studentId: NO_ID }, adminOnly(404)],
  // Candidate data also needs an ACTIVE organization (organizationMatrix tests).
  ['get', '/api/candidates?skill=strings', undefined, employerOnly(403)],
  ['get', `/api/candidates/${NO_ID}`, undefined, employerOnly(403)],
  ['get', `/api/candidates/${NO_ID}/skills/strings`, undefined, employerOnly(403)],
  // ---- Phase 12: an organization's shortlist and notes (404: not their organization) ----
  ['get', `/api/organizations/${NO_ID}/saved-candidates`, undefined, employerOnly(404)],
  ['put', `/api/organizations/${NO_ID}/saved-candidates/${NO_ID}`, undefined, employerOnly(404)],
  ['delete', `/api/organizations/${NO_ID}/saved-candidates/${NO_ID}`, undefined, employerOnly(404)],
  ['get', `/api/organizations/${NO_ID}/candidates/${NO_ID}/notes`, undefined, employerOnly(404)],
  [
    'post',
    `/api/organizations/${NO_ID}/candidates/${NO_ID}/notes`,
    { body: 'x' },
    employerOnly(404),
  ],
  [
    'patch',
    `/api/organizations/${NO_ID}/candidates/${NO_ID}/notes/${NO_ID}`,
    { body: 'x', revision: 1 },
    employerOnly(404),
  ],
  [
    'delete',
    `/api/organizations/${NO_ID}/candidates/${NO_ID}/notes/${NO_ID}`,
    undefined,
    employerOnly(404),
  ],
  [
    'patch',
    '/api/students/me/visibility',
    { discoverable: false },
    {
      anonymous: 401,
      unverifiedStudent: 200,
      student: 200,
      employer: 403,
      admin: 403,
      suspended: 403,
    },
  ],
  // Creating a public link needs a verified email (P4-7); revoking never does.
  [
    'post',
    '/api/students/me/public-link',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 403,
      student: 201,
      employer: 403,
      admin: 403,
      suspended: 403,
    },
  ],
  [
    'delete',
    '/api/students/me/public-link',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 204,
      student: 204,
      employer: 403,
      admin: 403,
      suspended: 403,
    },
  ],
  [
    'get',
    '/api/students/me/skills',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 200,
      student: 200,
      employer: 403,
      admin: 403,
      suspended: 403,
    },
  ],
  [
    'post',
    '/api/students/me/skills',
    {},
    {
      anonymous: 401,
      unverifiedStudent: 400,
      student: 400,
      employer: 403,
      admin: 403,
      suspended: 403,
    },
  ],
  [
    'delete',
    '/api/students/me/skills/0123456789abcdef01234567',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 404,
      student: 404,
      employer: 403,
      admin: 403,
      suspended: 403,
    },
  ],
  // ---- Phase 4: public profile: no sign-in; every caller gets the same answer ----
  [
    'get',
    '/api/public/profile',
    undefined,
    {
      anonymous: 404,
      unverifiedStudent: 404,
      student: 404,
      employer: 404,
      admin: 404,
      suspended: 404,
    },
  ],
  // ---- Phase 5: organizations (EMPLOYER only). `employer` here has no organization;
  // member roles and cross-organization access are in organizationMatrix tests. ----
  ['get', '/api/organizations/me', undefined, employerOnly(200)],
  ['post', '/api/organizations', {}, employerOnly(400)],
  ['patch', `/api/organizations/${NO_ID}`, {}, employerOnly(404)],
  ['post', `/api/organizations/${NO_ID}/resubmit`, {}, employerOnly(404)],
  ['get', `/api/organizations/${NO_ID}/members`, undefined, employerOnly(404)],
  ['patch', `/api/organizations/${NO_ID}/members/${NO_ID}`, {}, employerOnly(404)],
  ['delete', `/api/organizations/${NO_ID}/members/${NO_ID}`, undefined, employerOnly(404)],
  ['get', `/api/organizations/${NO_ID}/invites`, undefined, employerOnly(404)],
  ['post', `/api/organizations/${NO_ID}/invites`, {}, employerOnly(404)],
  ['delete', `/api/organizations/${NO_ID}/invites/${NO_ID}`, undefined, employerOnly(404)],
  // ---- Phase 5: invitations. Preview is public: the same answer for everyone. ----
  [
    'post',
    '/api/invites/preview',
    {},
    {
      anonymous: 400,
      unverifiedStudent: 400,
      student: 400,
      employer: 400,
      admin: 400,
      suspended: 400,
    },
  ],
  ['post', '/api/invites/accept', {}, employerOnly(400)],
  // ---- Phase 5: organization review (ADMIN only) ----
  ['get', '/api/admin/organizations', undefined, adminOnly(200)],
  ['get', `/api/admin/organizations/${NO_ID}`, undefined, adminOnly(404)],
  ['post', `/api/admin/organizations/${NO_ID}/approve`, {}, adminOnly(400)],
  ['post', `/api/admin/organizations/${NO_ID}/reject`, {}, adminOnly(400)],
  ['post', `/api/admin/organizations/${NO_ID}/suspend`, {}, adminOnly(400)],
  ['post', `/api/admin/organizations/${NO_ID}/reactivate`, {}, adminOnly(404)],
  // ---- Phase 13: administration ----
  ['get', '/api/admin/stats', undefined, adminOnly(200)],
  ['get', '/api/admin/skills', undefined, adminOnly(200)],
  ['get', '/api/admin/operations', undefined, adminOnly(200)],
  ['get', '/api/admin/audit-logs', undefined, adminOnly(200)],
  ['get', '/api/admin/users', undefined, adminOnly(200)],
  ['get', `/api/admin/users/${NO_ID}`, undefined, adminOnly(404)],
  ['post', `/api/admin/users/${NO_ID}/suspend`, { reason: 'x' }, adminOnly(404)],
  ['post', `/api/admin/users/${NO_ID}/reactivate`, {}, adminOnly(404)],
  // ---- Phase 6: published challenges (any signed-in user) ----
  ['get', '/api/challenges', undefined, signedIn(200)],
  ['get', '/api/challenges/no-such-challenge', undefined, signedIn(404)],
  // ---- Phase 7: submissions (STUDENT only; submitting and retrying need a verified email) ----
  ['post', '/api/submissions', {}, onlyFor('student')(400)],
  ['get', '/api/submissions', undefined, anyStudent(200)],
  ['get', `/api/submissions/${NO_ID}`, undefined, anyStudent(404)],
  ['get', `/api/submissions/${NO_ID}/status`, undefined, anyStudent(404)],
  ['get', `/api/submissions/${NO_ID}/challenge`, undefined, anyStudent(404)],
  ['post', `/api/submissions/${NO_ID}/retry`, {}, onlyFor('student')(404)],
  // ---- Phase 6: challenge management (ADMIN only; role checked before the body) ----
  ['get', '/api/admin/challenges', undefined, adminOnly(200)],
  ['post', '/api/admin/challenges', {}, adminOnly(400)],
  ['get', `/api/admin/challenges/${NO_ID}`, undefined, adminOnly(404)],
  ['delete', `/api/admin/challenges/${NO_ID}`, {}, adminOnly(400)],
  ['get', `/api/admin/challenges/${NO_ID}/versions/1`, undefined, adminOnly(404)],
  ['get', `/api/admin/challenges/${NO_ID}/versions/1/tests/${NO_ID}`, undefined, adminOnly(404)],
  ['post', `/api/admin/challenges/${NO_ID}/draft`, {}, adminOnly(400)],
  ['patch', `/api/admin/challenges/${NO_ID}/draft`, {}, adminOnly(400)],
  ['delete', `/api/admin/challenges/${NO_ID}/draft`, {}, adminOnly(400)],
  ['post', `/api/admin/challenges/${NO_ID}/draft/tests`, {}, adminOnly(400)],
  ['put', `/api/admin/challenges/${NO_ID}/draft/tests/${NO_ID}`, {}, adminOnly(400)],
  ['delete', `/api/admin/challenges/${NO_ID}/draft/tests/${NO_ID}`, {}, adminOnly(400)],
  ['put', `/api/admin/challenges/${NO_ID}/draft/test-order`, {}, adminOnly(400)],
  ['post', `/api/admin/challenges/${NO_ID}/versions/1/validate`, {}, adminOnly(404)],
  ['post', `/api/admin/challenges/${NO_ID}/publish`, {}, adminOnly(400)],
  ['post', `/api/admin/challenges/${NO_ID}/archive`, {}, adminOnly(400)],
  // Test-only routes exercising the role/verification guards later phases will use.
  [
    'get',
    '/t/student-only',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 200,
      student: 200,
      employer: 403,
      admin: 403,
      suspended: 403,
    },
  ],
  [
    'get',
    '/t/employer-only',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 403,
      student: 403,
      employer: 200,
      admin: 403,
      suspended: 403,
    },
  ],
  [
    'get',
    '/t/admin-only',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 403,
      student: 403,
      employer: 403,
      admin: 200,
      suspended: 403,
    },
  ],
  [
    'get',
    '/t/verified-student',
    undefined,
    {
      anonymous: 401,
      unverifiedStudent: 403,
      student: 200,
      employer: 403,
      admin: 403,
      suspended: 403,
    },
  ],
];

let ctx;
let guardApp;
const clients = {};

beforeAll(async () => {
  await connectTestDb();
  ctx = buildTestApp();

  // A tiny app with the real authenticate + guards on test routes, same secrets/DB.
  const authenticate = createAuthenticate({ env: ctx.env, clock: ctx.clock });
  guardApp = express();
  guardApp.use(cookieParser());
  const ok = (_req, res) => res.json({ ok: true });
  guardApp.get('/t/student-only', authenticate, requireRole('STUDENT'), ok);
  guardApp.get('/t/employer-only', authenticate, requireRole('EMPLOYER'), ok);
  guardApp.get('/t/admin-only', authenticate, requireRole('ADMIN'), ok);
  guardApp.get('/t/verified-student', authenticate, requireRole('STUDENT'), requireVerified, ok);
  guardApp.use(errorHandler(silentLogger));

  clients.anonymous = await createClient(ctx.app).init();
  clients.unverifiedStudent = await signUp(ctx, {
    email: 'z-unverified@example.com',
    verify: false,
  });
  clients.student = await signUp(ctx, { email: 'z-student@example.com' });
  clients.employer = await signUp(ctx, { email: 'z-employer@example.com', role: 'EMPLOYER' });
  await User.create({
    email: 'z-admin@example.com',
    passwordHash: await hashPassword(STRONG_PASSWORD),
    fullName: 'Z Admin',
    role: 'ADMIN',
    emailVerifiedAt: new Date(),
  });
  clients.admin = await createClient(ctx.app).init();
  await clients.admin.post('/api/auth/login', {
    email: 'z-admin@example.com',
    password: STRONG_PASSWORD,
  });
  clients.suspended = await signUp(ctx, { email: 'z-suspended@example.com' });
  await User.updateOne({ email: 'z-suspended@example.com' }, { status: 'SUSPENDED' });
});
afterAll(disconnectTestDb);

describe('authorization matrix (Z-01)', () => {
  for (const [method, path, body, expected] of MATRIX) {
    for (const actor of ACTORS) {
      it(`${method.toUpperCase()} ${path} as ${actor} → ${expected[actor]}`, async () => {
        const client = clients[actor];
        let res;
        if (path.startsWith('/t/')) {
          // Same cookies, sent to the guard test app.
          const { default: request } = await import('supertest');
          const cookie = [...client.jar.entries()]
            .map(([n, c]) => `${n}=${encodeURIComponent(c.value)}`)
            .join('; ');
          res = await request(guardApp).get(path).set('Cookie', cookie);
        } else {
          res = await client[method === 'delete' ? 'del' : method](path, body);
        }
        expect(res.status).toBe(expected[actor]);
      });
    }
  }

  it('every route in the matrix declares an expectation for every actor', () => {
    for (const [, path, , expected] of MATRIX)
      expect(Object.keys(expected).sort(), path).toEqual([...ACTORS].sort());
  });
});
