import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Challenge, Skill } from '@proofwork/shared/models';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';
import {
  act,
  addTest,
  createDraft,
  editDraft,
  expectData,
  makeAdmin,
  newDraft,
  publish,
  published,
  publishableDraft,
  setupSkills,
} from '../../test/challenges.js';

/** The student explorer and challenge page (/api/challenges). */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);

const API = '/api/challenges';
let ctx;
let admin;
let student;
let skills;
beforeEach(async () => {
  await clearDb();
  ctx = buildTestApp();
  skills = await setupSkills();
  admin = await makeAdmin(ctx);
  student = await seedUser(ctx, { email: 'student@example.com', role: 'STUDENT' });
});

const list = async (query = '') => {
  const res = await student.client.get(`${API}${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const titles = async (query) => (await list(query)).data.map((c) => c.title);
const page = (slug, client = student.client) => client.get(`${API}/${slug}`);

/** Publish one a minute apart, so "newest first" is well defined. */
async function publishNext(input) {
  ctx.clock.advance(60_000);
  return published(admin, skills, input);
}

describe('explorer', () => {
  beforeEach(async () => {
    const topics = (...slugs) => slugs.map((slug) => skills[slug].id);
    await publishNext({ title: 'Array Sum', topicIds: topics('arrays-hashing') });
    await publishNext({
      title: 'Longest Word',
      difficulty: 'MEDIUM',
      topicIds: topics('strings', 'arrays-hashing'),
    });
    await publishNext({ title: 'Word Puzzle', difficulty: 'HARD', topicIds: topics('strings') });
    const old = await publishNext({ title: 'Old Word' });
    await expectData(act(admin, old, 'archive'));
    await createDraft(admin, { title: 'Draft Word' });
  });

  it('lists only published challenges, newest first, with an allow-list of fields', async () => {
    const { data, meta } = await list();
    expect(data.map((c) => c.title)).toEqual(['Word Puzzle', 'Longest Word', 'Array Sum']);
    expect(meta).toEqual({ limit: 20, nextCursor: null });
    expect(data[1]).toEqual({
      slug: 'longest-word',
      title: 'Longest Word',
      difficulty: 'MEDIUM',
      skills: [
        { slug: 'strings', name: 'Strings' },
        { slug: 'arrays-hashing', name: 'Arrays & Hashing' },
        { slug: 'dsa', name: 'Data Structures & Algorithms' },
      ],
      publishedAt: expect.any(String),
    });
  });

  it.each([
    ['?difficulty=EASY', ['Array Sum']],
    ['?difficulty=HARD', ['Word Puzzle']],
    ['?skill=strings', ['Word Puzzle', 'Longest Word']],
    ['?skill=strings&skill=arrays-hashing', ['Longest Word']],
    ['?skill=dsa', ['Word Puzzle', 'Longest Word', 'Array Sum']],
    ['?skill=dynamic-programming', []],
    ['?skill=no-such-skill', []],
    ['?q=word', ['Word Puzzle', 'Longest Word']],
    ['?q=ORD+pu', ['Word Puzzle']],
    ['?q=draft', []],
    ['?q=old', []],
    ['?q=.*', []],
    ['?q=word&difficulty=MEDIUM&skill=strings', ['Longest Word']],
  ])('filters with %s', async (query, expected) => {
    expect(await titles(query)).toEqual(expected);
  });

  it('still lists and filters by a skill that has since been retired', async () => {
    await Skill.updateOne({ slug: 'strings' }, { status: 'INACTIVE' });
    expect(await titles('?skill=strings')).toEqual(['Word Puzzle', 'Longest Word']);
  });

  it('pages through with a signed cursor, also across equal publication times', async () => {
    await Challenge.collection.updateMany({}, { $set: { publishedAt: new Date(2026, 0, 1) } });
    const seen = [];
    let cursor = null;
    do {
      const body = await list(`?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      seen.push(...body.data.map((c) => c.slug));
      cursor = body.meta.nextCursor;
    } while (cursor);
    expect(seen.sort()).toEqual(['array-sum', 'longest-word', 'word-puzzle']);
  });

  it("refuses a forged cursor, and the admin list's cursor", async () => {
    const adminCursor = (await admin.client.get('/api/admin/challenges?limit=1')).body.meta
      .nextCursor;
    for (const cursor of ['x.y', adminCursor]) {
      const res = await student.client.get(`${API}?cursor=${encodeURIComponent(cursor)}`);
      expect(res.status).toBe(400);
    }
  });

  it.each(['?status=DRAFT', '?difficulty=easy', '?limit=51', '?progress=solved', '?skill=A!'])(
    'rejects %s',
    async (query) => {
      expect((await student.client.get(`${API}${query}`)).status).toBe(400);
    },
  );
});

describe('challenge page', () => {
  it('shows the published content with the public tests as examples', async () => {
    const challenge = await published(admin, skills, {
      limits: { timeLimitMs: 1500, memoryLimitMb: 128 },
      referenceSolution: { language: 'cpp17', sourceCode: 'int main() {}' },
    });
    const res = await page(challenge.slug);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      slug: 'sum-two-numbers',
      title: 'Sum Two Numbers',
      version: 1,
      statement: 'Read two integers and print their **sum**.',
      inputFormat: 'Two integers on one line.',
      outputFormat: 'One integer.',
      constraints: '- Each integer is between 0 and 100.',
      examples: [{ input: '1 2\n', output: '3\n', explanation: 'One plus two.' }],
      difficulty: 'EASY',
      skills: [
        { slug: 'arrays-hashing', name: 'Arrays & Hashing' },
        { slug: 'dsa', name: 'Data Structures & Algorithms' },
      ],
      limits: { timeLimitMs: 1500, memoryLimitMb: 128 },
      languages: ['cpp17'],
      publishedAt: challenge.publishedAt,
    });
  });

  it('lists examples in the test order', async () => {
    let draft = await publishableDraft(admin, skills);
    draft = await addTest(admin, draft, {
      visibility: 'PUBLIC',
      input: '5 5',
      expectedOutput: '10',
    });
    const [first, hidden, second] = draft.draft.tests.map((t) => t.id);
    draft = await expectData(
      admin.client.put(`/api/admin/challenges/${draft.id}/draft/test-order`, {
        revision: draft.revision,
        testIds: [second, hidden, first],
      }),
    );
    await publish(admin, draft);
    expect((await page(draft.slug)).body.data.examples.map((e) => e.input)).toEqual([
      '5 5',
      '1 2\n',
    ]);
  });

  it('keeps showing version 1 until version 2 is published', async () => {
    const v1 = await published(admin, skills);
    const before = (await page(v1.slug)).body.data;
    let draft = await editDraft(admin, await newDraft(admin, v1), {
      title: 'Version Two',
      statement: 'New text.',
    });
    draft = await addTest(admin, draft, { visibility: 'PUBLIC', input: '9 9' });
    expect((await page(v1.slug)).body.data).toEqual(before);
    expect(await titles()).toEqual(['Sum Two Numbers']);

    await publish(admin, draft);
    const after = (await page(v1.slug)).body.data;
    expect(after).toMatchObject({ version: 2, title: 'Version Two', statement: 'New text.' });
    expect(after.examples.map((e) => e.input)).toEqual(['1 2\n', '9 9']);
    expect(after.publishedAt).toBe(before.publishedAt);
  });

  it('answers 404 for a draft or unknown address, to admins too', async () => {
    const draft = await publishableDraft(admin, skills);
    for (const client of [student.client, admin.client]) {
      for (const slug of [draft.slug, 'nothing-here']) {
        const res = await page(slug, client);
        expect(res.status).toBe(404);
        expect(res.body.error).toMatchObject({
          code: 'NOT_FOUND',
          message: 'Challenge not found.',
        });
      }
    }
    expect((await page('Not%20A%20Slug')).status).toBe(400);
  });

  it('answers 410 for an archived challenge, with nothing about it', async () => {
    const challenge = await published(admin, skills);
    await expectData(act(admin, challenge, 'archive'));
    const res = await page(challenge.slug);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('GONE');
    expect(res.body.data).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('Sum Two');
  });

  it('is open to unverified students and employers, but not to anonymous visitors', async () => {
    const challenge = await published(admin, skills);
    const unverified = await seedUser(ctx, {
      email: 'new@example.com',
      role: 'STUDENT',
      verified: false,
    });
    const employer = await seedUser(ctx, { email: 'boss@example.com' });
    for (const client of [unverified.client, employer.client]) {
      expect((await page(challenge.slug, client)).status).toBe(200);
    }
    const anonymous = await createClient(ctx.app).init();
    expect((await page(challenge.slug, anonymous)).status).toBe(401);
    expect((await anonymous.get(API)).status).toBe(401);
  });

  it('limits one account to 120 reads a minute, without affecting others', async () => {
    for (let i = 0; i < 120; i += 1) expect((await student.client.get(API)).status).toBe(200);
    const res = await student.client.get(API);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(res.headers['retry-after']).toBeDefined();
    expect((await admin.client.get(API)).status).toBe(200);
  });
});

describe('indexes', () => {
  /** Every stage name in a query plan. */
  const stages = (plan) => [
    plan.stage,
    ...[plan.inputStage, ...(plan.inputStages ?? [])].filter(Boolean).flatMap(stages),
  ];

  const explain = async (filter, sort) => {
    const result = await Challenge.find(filter).sort(sort).limit(21).explain('queryPlanner');
    const winner = result.queryPlanner.winningPlan;
    return stages(winner.queryPlan ?? winner);
  };

  beforeEach(async () => {
    const base = { revision: 1, latestVersionNumber: 1 };
    await Challenge.collection.insertMany(
      Array.from({ length: 200 }, (_, i) => ({
        ...base,
        slug: `c-${i}`,
        status: i % 4 === 0 ? 'DRAFT' : 'PUBLISHED',
        publishedAt: new Date(2026, 0, 1, 0, i),
        createdAt: new Date(2026, 0, 1, 0, i),
        listing: {
          title: `C ${i}`,
          titleKey: `c ${i}`,
          difficulty: ['EASY', 'MEDIUM', 'HARD'][i % 3],
          skillIds: [skills[i % 2 ? 'strings' : 'arrays-hashing']._id],
        },
      })),
    );
  });

  const onlyPublished = { status: 'PUBLISHED' };
  const newest = { publishedAt: -1, _id: -1 };

  it.each([
    ['the explorer', () => onlyPublished],
    ['a difficulty', () => ({ ...onlyPublished, 'listing.difficulty': 'EASY' })],
    ['a skill', () => ({ ...onlyPublished, 'listing.skillIds': { $all: [skills.strings._id] } })],
    ['a title search', () => ({ ...onlyPublished, 'listing.titleKey': /c 1/ })],
  ])('serves %s from an index, already sorted', async (_label, filter) => {
    const plan = await explain(filter(), newest);
    expect(plan).toContain('IXSCAN');
    expect(plan).not.toContain('COLLSCAN');
    expect(plan).not.toContain('SORT');
  });

  it('serves later pages without scanning the collection', async () => {
    const before = new Date(2026, 0, 1, 1, 0);
    const plan = await explain(
      {
        ...onlyPublished,
        $or: [{ publishedAt: { $lt: before } }, { publishedAt: before }],
      },
      newest,
    );
    expect(plan).not.toContain('COLLSCAN');
  });

  it('serves the admin list from an index', async () => {
    const plan = await explain({}, { createdAt: -1, _id: -1 });
    expect(plan).toContain('IXSCAN');
    expect(plan).not.toContain('SORT');
  });
});
