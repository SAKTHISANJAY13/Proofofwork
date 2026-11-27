import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { StudentProfile, User } from '@proofwork/shared/models';
import { hashPassword } from '../../lib/passwords.js';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
} from '../../test/helpers.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const PROFILE = '/api/students/me/profile';
const patch = (client, body) => client.patch(PROFILE, body);

async function setup(opts = {}) {
  const ctx = buildTestApp();
  const client = await signUp(ctx, { email: 'ada@example.com', ...opts });
  return { ctx, client };
}

describe('GET /students/me/profile', () => {
  it('returns empty defaults without creating a document', async () => {
    const { client } = await setup();
    const res = await client.get(PROFILE);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      fullName: 'Test User',
      email: 'ada@example.com',
      emailVerified: true,
      headline: null,
      bio: null,
      location: null,
      education: null,
      links: { github: null, linkedin: null, portfolio: null },
      visibility: { discoverable: false, publicLink: { active: false, createdAt: null } },
      completion: { percent: 0 },
    });
    expect(await StudentProfile.countDocuments()).toBe(0);
  });

  it('requires sign-in and the STUDENT role', async () => {
    const { ctx } = await setup();
    const anon = await createClient(ctx.app).init();
    expect((await anon.get(PROFILE)).status).toBe(401);
    const employer = await signUp(ctx, { email: 'emp@example.com', role: 'EMPLOYER' });
    expect((await employer.get(PROFILE)).status).toBe(403);
    await User.create({
      email: 'root@example.com',
      passwordHash: await hashPassword(STRONG_PASSWORD),
      fullName: 'Root',
      role: 'ADMIN',
      emailVerifiedAt: new Date(),
    });
    const admin = await createClient(ctx.app).init();
    await admin.post('/api/auth/login', { email: 'root@example.com', password: STRONG_PASSWORD });
    expect((await admin.get(PROFILE)).status).toBe(403);
  });

  it('unverified students can view and edit their profile', async () => {
    const { client } = await setup({ verify: false });
    expect((await client.get(PROFILE)).body.data.emailVerified).toBe(false);
    expect((await patch(client, { headline: 'Learning C++' })).status).toBe(200);
  });
});

describe('PATCH /students/me/profile', () => {
  it('creates the profile on first save and returns the full view', async () => {
    const { client } = await setup();
    const res = await patch(client, {
      headline: '  CS undergrad who likes graphs  ',
      bio: 'Line one\r\nLine two',
      location: 'Chennai, India',
      education: {
        institution: 'Anna University',
        degree: 'B.E.',
        fieldOfStudy: 'Computer Science',
        graduationYear: 2027,
      },
      links: { github: 'https://github.com/ada/', linkedin: '', portfolio: 'https://ada.dev' },
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      headline: 'CS undergrad who likes graphs',
      bio: 'Line one\nLine two',
      location: 'Chennai, India',
      education: {
        institution: 'Anna University',
        degree: 'B.E.',
        fieldOfStudy: 'Computer Science',
        graduationYear: 2027,
      },
      links: { github: 'https://github.com/ada', linkedin: null, portfolio: 'https://ada.dev/' },
    });
    const doc = await StudentProfile.findOne().lean();
    expect(doc.educationKeys).toEqual({ institution: 'anna university', degree: 'b.e.' });
  });

  it('updates only the keys sent; sections are replaced as a whole; null clears', async () => {
    const { client } = await setup();
    await patch(client, {
      headline: 'H',
      education: { institution: 'A', degree: 'B', fieldOfStudy: 'C', graduationYear: 2026 },
    });
    let res = await patch(client, { bio: 'New bio' });
    expect(res.body.data).toMatchObject({
      headline: 'H',
      bio: 'New bio',
      education: { institution: 'A' },
    });
    res = await patch(client, {
      education: { institution: 'X', degree: null, fieldOfStudy: null, graduationYear: null },
    });
    expect(res.body.data.education).toEqual({
      institution: 'X',
      degree: null,
      fieldOfStudy: null,
      graduationYear: null,
    });
    res = await patch(client, { headline: null, education: null, links: null });
    expect(res.body.data).toMatchObject({
      headline: null,
      education: null,
      links: { github: null, linkedin: null, portfolio: null },
    });
    res = await patch(client, {
      education: { institution: '', degree: ' ', fieldOfStudy: null, graduationYear: null },
    });
    expect(res.body.data.education).toBeNull(); // an all-empty section is no section
  });

  it('updating fullName writes users.fullName (the single source) and shows in /auth/me', async () => {
    const { client } = await setup();
    const res = await patch(client, { fullName: '  Ada   King  ' });
    expect(res.body.data.fullName).toBe('Ada King');
    expect((await client.get('/api/auth/me')).body.data.user.fullName).toBe('Ada King');
    expect(await StudentProfile.countDocuments()).toBe(0); // name-only change creates no profile
  });

  it('rejects fields it does not own (mass assignment)', async () => {
    const { client } = await setup();
    for (const body of [
      { userId: '0123456789abcdef01234567' },
      { visibility: { discoverable: true } },
      { publicLink: { tokenHash: 'x' } },
      { email: 'evil@example.com' },
      { role: 'ADMIN' },
      { status: 'ACTIVE' },
      { evidenceStatus: 'DEMONSTRATED' },
      { education: { institution: 'A', verified: true } },
      { links: { github: null, twitter: 'https://x.com/a' } },
    ]) {
      const res = await patch(client, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(await StudentProfile.countDocuments()).toBe(0);
    expect((await User.findOne().lean()).email).toBe('ada@example.com');
  });

  it('rejects an empty update', async () => {
    const { client } = await setup();
    expect((await patch(client, {})).status).toBe(400);
  });

  it('validates links with clear messages on the right field', async () => {
    const { client } = await setup();
    const res = await patch(client, {
      links: { github: 'https://gitlab.com/ada', linkedin: null, portfolio: 'javascript:alert(1)' },
    });
    expect(res.status).toBe(400);
    const paths = res.body.error.details.map((d) => d.path).sort();
    expect(paths).toEqual(['links.github', 'links.portfolio']);
    expect(res.body.error.details.find((d) => d.path === 'links.github').message).toMatch(
      /github\.com/,
    );
  });

  it('location accepts city/country only (no digits, so no street numbers or postcodes)', async () => {
    const { client } = await setup();
    for (const ok of [
      'Chennai, India',
      'São Paulo',
      'Côte d’Ivoire',
      'Bengaluru (Karnataka), India',
    ]) {
      expect((await patch(client, { location: ok })).status, ok).toBe(200);
    }
    for (const bad of ['12 Baker Street, London', 'Chennai 600001', '<script>', '#4']) {
      expect((await patch(client, { location: bad })).status, bad).toBe(400);
    }
    expect((await patch(client, { location: 'x'.repeat(101) })).status).toBe(400);
  });

  it('validates graduation year range and integers', async () => {
    const { client } = await setup();
    const year = new Date().getFullYear();
    const edu = (graduationYear) => ({
      education: { institution: 'A', degree: 'B', fieldOfStudy: null, graduationYear },
    });
    expect((await patch(client, edu(1990))).status).toBe(200);
    expect((await patch(client, edu(year + 8))).status).toBe(200);
    expect((await patch(client, edu(1989))).status).toBe(400);
    expect((await patch(client, edu(year + 9))).status).toBe(400);
    expect((await patch(client, edu(2026.5))).status).toBe(400);
    expect((await patch(client, edu('2026'))).status).toBe(400);
  });

  it('enforces lengths and strips control characters', async () => {
    const { client } = await setup();
    expect((await patch(client, { headline: 'x'.repeat(121) })).status).toBe(400);
    expect((await patch(client, { bio: 'x'.repeat(2001) })).status).toBe(400);
    expect((await patch(client, { fullName: 'A' })).status).toBe(400);
    const [nul, zwsp, bel] = [0x00, 0x200b, 0x07].map((c) => String.fromCodePoint(c));
    const res = await patch(client, {
      headline: `Hello${nul}${zwsp}world${bel}`,
      bio: `keep\nlines\ttabs${nul}`,
    });
    expect(res.body.data).toMatchObject({ headline: 'Helloworld', bio: 'keep\nlines\ttabs' });
  });

  it('reports profile completion as the student fills it in', async () => {
    const { client } = await setup();
    const res = await patch(client, {
      headline: 'H',
      bio: 'b'.repeat(60),
      education: { institution: 'A', degree: 'B', fieldOfStudy: null, graduationYear: 2027 },
      links: { github: 'https://github.com/ada', linkedin: null, portfolio: null },
    });
    expect(res.body.data.completion.percent).toBe(80); // skills come in CP5
    expect(res.body.data.completion.items.find((i) => i.key === 'skills').done).toBe(false);
  });

  it('each student only ever touches their own profile', async () => {
    const ctx = buildTestApp();
    const ada = await signUp(ctx, { email: 'ada@example.com' });
    const bob = await signUp(ctx, { email: 'bob@example.com' });
    await patch(ada, { headline: 'Ada' });
    await patch(bob, { headline: 'Bob' });
    expect((await ada.get(PROFILE)).body.data.headline).toBe('Ada');
    expect((await bob.get(PROFILE)).body.data.headline).toBe('Bob');
    expect(await StudentProfile.countDocuments()).toBe(2);
  });

  it('concurrent first saves create exactly one profile', async () => {
    const { client } = await setup();
    const results = await Promise.all([
      patch(client, { headline: 'A' }),
      patch(client, { bio: 'B' }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(await StudentProfile.countDocuments()).toBe(1);
  });
});
