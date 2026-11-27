import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Skill } from '@proofwork/shared/models';
import {
  buildTestApp,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
} from '../../test/helpers.js';
import { SKILLS } from '../../scripts/seed/skills.data.js';
import { seedSkills } from './seedSkills.js';

let student;
let employer;

beforeAll(async () => {
  await connectTestDb();
  await seedSkills([
    ...SKILLS,
    { slug: 'cobol', name: 'COBOL', kind: 'CLAIM_ONLY', category: 'Languages', status: 'INACTIVE' },
  ]);
  const ctx = buildTestApp();
  student = await signUp(ctx, { email: 'skills-student@example.com' });
  employer = await signUp(ctx, { email: 'skills-employer@example.com', role: 'EMPLOYER' });
  student.ctx = ctx;
});
afterAll(disconnectTestDb);

const names = (res) => res.body.data.map((s) => s.name);
const search = (query = '') => student.get(`/api/skills${query}`);

describe('GET /api/skills', () => {
  it('requires sign-in', async () => {
    const anon = await createClient(student.ctx.app).init();
    expect((await anon.get('/api/skills')).status).toBe(401);
  });

  it('browses active skills only, grouped by category then name', async () => {
    const res = await search('?limit=50');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(SKILLS.length);
    expect(names(res)).not.toContain('COBOL');
    const cats = res.body.data.map((s) => s.category);
    expect(cats).toEqual([...cats].sort());
  });

  it('returns only the allow-listed fields', async () => {
    const [first] = (await search('?q=c%2B%2B')).body.data;
    expect(Object.keys(first).sort()).toEqual([
      'active',
      'assessable',
      'category',
      'description',
      'id',
      'kind',
      'name',
      'slug',
    ]);
    expect(first).toMatchObject({ name: 'C++', kind: 'LANGUAGE', assessable: true, active: true });
  });

  it('matches name prefixes, ignoring case and extra whitespace', async () => {
    expect(names(await search('?q=dyn'))).toEqual(['Dynamic Programming']);
    expect(names(await search(`?q=${encodeURIComponent('   DYNAMIC   prog ')}`))).toEqual([
      'Dynamic Programming',
    ]);
  });

  it('matches words inside names ("hashing" → Arrays & Hashing)', async () => {
    expect(names(await search('?q=hashing'))).toContain('Arrays & Hashing');
  });

  it('matches aliases ("dp", "js", "os")', async () => {
    expect(names(await search('?q=dp'))).toEqual(['Dynamic Programming']);
    expect(names(await search('?q=js'))).toContain('JavaScript');
    expect(names(await search('?q=os'))).toContain('Operating Systems');
  });

  it('ranks: name starts with → a word starts with → alias only, then alphabetical', async () => {
    expect(names(await search('?q=d'))).toEqual([
      'Data Structures & Algorithms', // name prefix
      'Database Management Systems', // name prefix
      'Dynamic Programming', // name prefix
      'Linear Data Structures', // a word in the name ("data")
      'Trees & Graphs', // alias only ("dfs")
    ]);
  });

  it('never matches inactive skills, even by exact name', async () => {
    expect(names(await search('?q=cobol'))).toEqual([]);
  });

  it('treats regex characters as plain text (no injection, no errors)', async () => {
    for (const q of ['.*', '(', '[a-z]+', '^', '\\', '$where']) {
      const res = await search(`?q=${encodeURIComponent(q)}`);
      expect(res.status, q).toBe(200);
      expect(res.body.data, q).toEqual([]);
    }
  });

  it('filters by category and kind', async () => {
    const tools = await search('?category=Tools');
    expect(names(tools)).toEqual(['Git']);
    const topics = await search('?kind=TOPIC&limit=50');
    expect(topics.body.data).toHaveLength(7);
    expect(topics.body.data.every((s) => s.kind === 'TOPIC')).toBe(true);
  });

  it('caps and validates query parameters', async () => {
    expect((await search('?limit=3')).body.data).toHaveLength(3);
    expect((await search('?limit=51')).status).toBe(400);
    expect((await search(`?q=${'x'.repeat(51)}`)).status).toBe(400);
    expect((await search('?category=Cooking')).status).toBe(400);
    expect((await search('?status=INACTIVE')).status).toBe(400); // unknown parameter
  });

  it('is available to employers too (they will filter candidates by skill)', async () => {
    expect((await employer.get('/api/skills?q=react')).status).toBe(200);
  });
});

describe('GET /api/skills/categories', () => {
  it('lists categories with counts of active skills, in display order', async () => {
    const res = await student.get('/api/skills/categories');
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toEqual({ category: 'Languages', count: 4 }); // COBOL is inactive
    const total = res.body.data.reduce((n, c) => n + c.count, 0);
    expect(total).toBe(await Skill.countDocuments({ status: 'ACTIVE' }));
  });
});
