import { Writable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { Skill, StudentProfile, StudentSkill, User } from '@proofwork/shared/models';
import { createLogger } from '../../config/logger.js';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
  testEnv,
} from '../../test/helpers.js';
import { maskSensitiveUrl } from './publicLink.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const tokenOf = (res) => res.body.data.urlPath.split('#')[1];
const PUBLIC = '/api/public/profile';
const publicGet = (client, token) => client.get(PUBLIC, { headers: { 'X-Profile-Token': token } });
const publicGetWith = (client, headers) =>
  client.get(PUBLIC, { headers: { 'X-Profile-Token': 'A'.repeat(43), ...headers } });

async function studentWithProfile(ctx, email = 'ada@example.com', opts = {}) {
  const client = await signUp(ctx, { email, ...opts });
  await client.patch('/api/students/me/profile', {
    fullName: 'Ada Lovelace',
    headline: 'CS undergrad',
    bio: 'I like graphs.',
    education: {
      institution: 'Anna University',
      degree: 'B.E.',
      fieldOfStudy: 'CSE',
      graduationYear: 2027,
    },
    links: { github: 'https://github.com/ada', linkedin: null, portfolio: null },
  });
  return client;
}

describe('discoverability (P1, P4-7)', () => {
  it('is off by default and can be turned on and off by a verified student', async () => {
    const ctx = buildTestApp();
    const client = await studentWithProfile(ctx);
    expect((await client.get('/api/students/me/profile')).body.data.visibility.discoverable).toBe(
      false,
    );
    let res = await client.patch('/api/students/me/visibility', { discoverable: true });
    expect(res.body.data.visibility.discoverable).toBe(true);
    res = await client.patch('/api/students/me/visibility', { discoverable: false });
    expect(res.body.data.visibility.discoverable).toBe(false);
  });

  it('turning it ON needs a verified email; turning it OFF never does', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'unv@example.com', verify: false });
    const on = await client.patch('/api/students/me/visibility', { discoverable: true });
    expect(on.status).toBe(403);
    expect(on.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    expect(
      (await client.patch('/api/students/me/visibility', { discoverable: false })).status,
    ).toBe(200);
    expect(await StudentProfile.countDocuments()).toBe(0); // turning off never creates a profile
  });

  it('accepts only the discoverable flag', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'v@example.com' });
    for (const body of [
      {},
      { discoverable: 'yes' },
      { discoverable: true, publicLink: true },
      { userId: 'x', discoverable: true },
    ]) {
      expect(
        (await client.patch('/api/students/me/visibility', body)).status,
        JSON.stringify(body),
      ).toBe(400);
    }
  });
});

describe('public link (P4-8)', () => {
  it('is shown once as /p#<256-bit token>; only the hash is stored', async () => {
    const ctx = buildTestApp();
    const client = await studentWithProfile(ctx);
    const res = await client.post('/api/students/me/public-link');
    expect(res.status).toBe(201);
    expect(res.body.data.urlPath).toMatch(/^\/p#[A-Za-z0-9_-]{43}$/);
    const token = tokenOf(res);

    const dump = JSON.stringify(
      await mongoose.connection.db.collection('studentprofiles').find().toArray(),
    );
    expect(dump).not.toContain(token);
    expect((await StudentProfile.findOne().lean()).publicLink.tokenHash).toMatch(/^[a-f0-9]{64}$/);

    // The student's own view says a link is active, but can never show the token again.
    const own = (await client.get('/api/students/me/profile')).body;
    expect(own.data.visibility.publicLink.active).toBe(true);
    expect(JSON.stringify(own)).not.toContain(token);
  });

  it('stamps the link with the injected clock', async () => {
    const ctx = buildTestApp();
    const client = await studentWithProfile(ctx);
    ctx.clock.advance(60_000);
    const res = await client.post('/api/students/me/public-link');
    expect(res.body.data.createdAt).toBe(ctx.clock.now().toISOString());
  });

  it('needs a verified email', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'unv@example.com', verify: false });
    expect((await client.post('/api/students/me/public-link')).body.error.code).toBe(
      'EMAIL_NOT_VERIFIED',
    );
  });

  it('regenerating replaces the token: the old link stops working immediately', async () => {
    const ctx = buildTestApp();
    const client = await studentWithProfile(ctx);
    const first = tokenOf(await client.post('/api/students/me/public-link'));
    const second = tokenOf(await client.post('/api/students/me/public-link'));
    expect(second).not.toBe(first);
    const anon = await createClient(ctx.app).init();
    expect((await publicGet(anon, first)).status).toBe(404);
    expect((await publicGet(anon, second)).status).toBe(200);
  });

  it('revoking deletes the hash; re-enabling issues a new token, the old one stays dead', async () => {
    const ctx = buildTestApp();
    const client = await studentWithProfile(ctx);
    const old = tokenOf(await client.post('/api/students/me/public-link'));
    expect((await client.del('/api/students/me/public-link')).status).toBe(204);
    expect((await StudentProfile.findOne().lean()).publicLink).toBeNull();
    const anon = await createClient(ctx.app).init();
    expect((await publicGet(anon, old)).status).toBe(404);
    const fresh = tokenOf(await client.post('/api/students/me/public-link'));
    expect((await publicGet(anon, old)).status).toBe(404);
    expect((await publicGet(anon, fresh)).status).toBe(200);
    expect((await client.del('/api/students/me/public-link')).status).toBe(204);
    expect((await client.del('/api/students/me/public-link')).status).toBe(204); // repeat is harmless
  });

  it('works without an existing profile (creates one)', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'new@example.com' });
    const token = tokenOf(await client.post('/api/students/me/public-link'));
    const anon = await createClient(ctx.app).init();
    const res = await publicGet(anon, token);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      fullName: 'Test User',
      headline: null,
      education: null,
      claimedSkills: [],
    });
  });
});

describe('GET /api/public/profile (token in X-Profile-Token)', () => {
  it('returns exactly the allow-listed fields, no private data, with no-store + noindex', async () => {
    const ctx = buildTestApp();
    const client = await studentWithProfile(ctx);
    const token = tokenOf(await client.post('/api/students/me/public-link'));
    const user = await User.findOne().lean();
    const profile = await StudentProfile.findOne().lean();
    const anon = await createClient(ctx.app).init();

    const res = await publicGet(anon, token);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data).sort()).toEqual(
      [
        'bio',
        'claimedSkills',
        'disclaimer',
        'education',
        'fullName',
        'headline',
        'links',
        'location',
      ].sort(),
    );
    expect(Object.keys(res.body.data.education).sort()).toEqual([
      'degree',
      'fieldOfStudy',
      'graduationYear',
      'institution',
    ]);
    const text = JSON.stringify(res.body);
    for (const secret of [
      user.email,
      String(user._id),
      String(profile._id),
      profile.publicLink.tokenHash,
      'discoverable',
      'visibility',
      'createdAt',
      'status',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
  });

  it('shows location only when the student provided it (P4-6)', async () => {
    const ctx = buildTestApp();
    const client = await studentWithProfile(ctx);
    const token = tokenOf(await client.post('/api/students/me/public-link'));
    const anon = await createClient(ctx.app).init();
    expect((await publicGet(anon, token)).body.data.location).toBeNull();
    await client.patch('/api/students/me/profile', { location: 'Chennai, India' });
    expect((await publicGet(anon, token)).body.data.location).toBe('Chennai, India');
  });

  it('lists claimed skills as CLAIMED with a disclaimer, including retired skills (P4-3)', async () => {
    const ctx = buildTestApp();
    const client = await studentWithProfile(ctx);
    const token = tokenOf(await client.post('/api/students/me/public-link'));
    const user = await User.findOne().lean();
    const cpp = await Skill.create({
      name: 'C++',
      kind: 'LANGUAGE',
      category: 'Languages',
      slug: 'cpp',
    });
    const cobol = await Skill.create({
      name: 'COBOL',
      kind: 'CLAIM_ONLY',
      category: 'Languages',
      status: 'INACTIVE',
    });
    const git = await Skill.create({ name: 'Git', kind: 'CLAIM_ONLY', category: 'Tools' });
    await StudentSkill.create([
      { studentId: user._id, skillId: git._id },
      { studentId: user._id, skillId: cpp._id },
      { studentId: user._id, skillId: cobol._id },
    ]);
    const anon = await createClient(ctx.app).init();
    const res = await publicGet(anon, token);
    expect(res.body.data.claimedSkills).toEqual([
      { name: 'C++', category: 'Languages', evidenceStatus: 'CLAIMED' },
      { name: 'COBOL', category: 'Languages', evidenceStatus: 'CLAIMED' },
      { name: 'Git', category: 'Tools', evidenceStatus: 'CLAIMED' },
    ]);
    expect(res.body.data.disclaimer).toMatch(/self-reported.*not proctored/s);
  });

  it('unknown, malformed, revoked and suspended all give the identical 404', async () => {
    const ctx = buildTestApp();
    const client = await studentWithProfile(ctx);
    const revoked = tokenOf(await client.post('/api/students/me/public-link'));
    await client.del('/api/students/me/public-link');
    const other = await studentWithProfile(ctx, 'bob@example.com');
    const suspended = tokenOf(await other.post('/api/students/me/public-link'));
    await User.updateOne({ email: 'bob@example.com' }, { status: 'SUSPENDED' });

    const anon = await createClient(ctx.app).init();
    const responses = await Promise.all(
      ['A'.repeat(43), 'short', 'x'.repeat(200), '../../etc', revoked, suspended].map((t) =>
        publicGet(anon, t),
      ),
    );
    for (const r of responses) {
      expect(r.status).toBe(404);
      const { requestId: _r, ...error } = r.body.error;
      expect(error).toEqual({ code: 'NOT_FOUND', message: 'This profile is not available.' });
    }
  });

  it('needs no sign-in, and signed-in users see the same public view', async () => {
    const ctx = buildTestApp();
    const client = await studentWithProfile(ctx);
    const token = tokenOf(await client.post('/api/students/me/public-link'));
    const anon = await createClient(ctx.app).init();
    expect((await publicGet(client, token)).body).toEqual((await publicGet(anon, token)).body);
  });

  it('is rate limited to 60 requests per minute per IP', async () => {
    const ctx = buildTestApp();
    const anon = await createClient(ctx.app).init();
    for (let i = 0; i < 60; i += 1) await publicGet(anon, 'A'.repeat(43));
    const res = await publicGet(anon, 'A'.repeat(43));
    expect(res.status).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('never writes the token to the logs', async () => {
    const lines = [];
    const destination = new Writable({ write: (c, _e, cb) => (lines.push(c.toString()), cb()) });
    const ctx = buildTestApp({ logger: createLogger({ level: 'trace', destination }) });
    const client = await studentWithProfile(ctx);
    const token = tokenOf(await client.post('/api/students/me/public-link'));
    const anon = await createClient(ctx.app).init();
    await publicGet(anon, token);
    await publicGet(anon, 'B'.repeat(43)); // a 404 is logged too
    const logs = lines.join('');
    expect(logs).toContain('"x-profile-token":"[redacted]"');
    expect(logs).not.toContain(token);
    expect(logs).not.toContain('B'.repeat(43));
  });

  it('never logs the token on error paths either (unexpected 500, 404, rate limit)', async () => {
    const lines = [];
    const destination = new Writable({ write: (c, _e, cb) => (lines.push(c.toString()), cb()) });
    const ctx = buildTestApp({ logger: createLogger({ level: 'trace', destination }) });
    const client = await studentWithProfile(ctx);
    const token = tokenOf(await client.post('/api/students/me/public-link'));
    const anon = await createClient(ctx.app).init();

    // An unexpected failure deep in the handler → generic 500 + "Unhandled error" log.
    const spy = vi.spyOn(StudentProfile, 'findOne').mockImplementationOnce(() => {
      throw new Error('simulated database failure');
    });
    expect((await publicGet(anon, token)).status).toBe(500);
    spy.mockRestore();
    // Malformed, unknown and rate-limited requests.
    await publicGet(anon, `${token.slice(0, 20)}!!`);
    for (let i = 0; i < 61; i += 1) await publicGet(anon, token);

    const logs = lines.join('');
    expect(logs).toContain('Unhandled error');
    expect(logs).toContain('"x-profile-token":"[redacted]"');
    expect(logs).not.toContain(token);
    expect(logs).not.toContain(token.slice(0, 20));
  });

  it('TRUST_PROXY=0 (default): X-Forwarded-For is ignored, so it cannot be used to dodge the limit', async () => {
    const ctx = buildTestApp(); // TRUST_PROXY defaults to 0
    const anon = await createClient(ctx.app).init();
    const statuses = [];
    for (let i = 0; i < 61; i += 1) {
      const res = await publicGetWith(anon, { 'X-Forwarded-For': `198.51.100.${i}` }); // a new "client IP" every time
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 60).every((s) => s === 404)).toBe(true);
    expect(statuses[60]).toBe(429);
  });

  it('TRUST_PROXY=1: only the address added by our own proxy counts; client-supplied entries are ignored', async () => {
    const ctx = buildTestApp({ env: testEnv({ TRUST_PROXY: '1' }) });
    const anon = await createClient(ctx.app).init();
    // An attacker controls everything LEFT of the last entry; the last entry is what
    // our (single, trusted) proxy appended: the real client address.
    const get = (xff) => publicGetWith(anon, { 'X-Forwarded-For': xff });
    for (let i = 0; i < 60; i += 1) await get(`10.0.0.${i}, 203.0.113.7`);
    expect((await get('10.9.9.9, 203.0.113.7')).status).toBe(429); // spoofing the left part doesn't help
    expect((await get('10.0.0.1, 203.0.113.8')).status).toBe(404); // a genuinely different client isn't blocked
  });

  it('a missing header, or the token in the path or query, never finds a profile', async () => {
    const ctx = buildTestApp();
    const client = await studentWithProfile(ctx);
    const token = tokenOf(await client.post('/api/students/me/public-link'));
    const anon = await createClient(ctx.app).init();
    for (const url of [
      PUBLIC,
      `${PUBLIC}?token=${token}`,
      `${PUBLIC}/${token}`,
      `/api/public/profiles/${token}`,
    ]) {
      const res = await anon.get(url);
      expect(res.status, url.replace(token, '<token>')).toBe(404);
    }
  });

  it('marks every response no-store + noindex, including 404 and 429', async () => {
    const ctx = buildTestApp();
    const anon = await createClient(ctx.app).init();
    let res = await publicGet(anon, 'A'.repeat(43));
    expect([res.status, res.headers['cache-control'], res.headers['x-robots-tag']]).toEqual([
      404,
      'no-store',
      'noindex, nofollow',
    ]);
    for (let i = 0; i < 60; i += 1) res = await publicGet(anon, 'A'.repeat(43));
    expect([res.status, res.headers['cache-control'], res.headers['x-robots-tag']]).toEqual([
      429,
      'no-store',
      'noindex, nofollow',
    ]);
  });

  it('allows the custom header cross-origin only from the configured frontend', async () => {
    const ctx = buildTestApp();
    const preflight = (origin) =>
      request(ctx.app)
        .options(PUBLIC)
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'x-profile-token');
    const ok = await preflight(ctx.env.FRONTEND_URL);
    expect(ok.headers['access-control-allow-origin']).toBe(ctx.env.FRONTEND_URL);
    expect(ok.headers['access-control-allow-headers']).toContain('x-profile-token');
    expect(
      (await preflight('https://evil.example')).headers['access-control-allow-origin'],
    ).not.toBe('https://evil.example');
  });

  it('masks a token put in the URL by mistake before logging it', async () => {
    const lines = [];
    const destination = new Writable({ write: (c, _e, cb) => (lines.push(c.toString()), cb()) });
    const ctx = buildTestApp({ logger: createLogger({ level: 'trace', destination }) });
    const anon = await createClient(ctx.app).init();
    const secret = 'S'.repeat(43);
    await anon.get(`${PUBLIC}?token=${secret}`);
    await anon.get(`${PUBLIC}/${secret}`);
    await anon.get(`/api/public/profiles/${secret}`);
    const logs = lines.join('');
    expect(logs).toContain('/api/public/profile/[redacted]');
    expect(logs).not.toContain(secret);
  });

  it('maskSensitiveUrl masks anything after the public route and nothing else', () => {
    expect(maskSensitiveUrl('/api/public/profile?token=abc')).toBe(
      '/api/public/profile/[redacted]',
    );
    expect(maskSensitiveUrl('/api/public/profiles/abc?x=1')).toBe(
      '/api/public/profiles/[redacted]',
    );
    expect(maskSensitiveUrl('/api/public/profile')).toBe('/api/public/profile');
    expect(maskSensitiveUrl('/api/students/me/profile?x=1')).toBe('/api/students/me/profile?x=1');
  });
});
