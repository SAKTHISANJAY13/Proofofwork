import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Challenge } from '@proofwork/shared/models';
import { buildTestApp, clearDb, connectTestDb, disconnectTestDb } from '../../test/helpers.js';
import {
  ADMIN,
  act,
  createDraft,
  expectData,
  makeAdmin,
  published,
  setupSkills,
} from '../../test/challenges.js';

/** The admin list (A1): every status, with search and filters. */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);

let admin;
beforeAll(async () => {
  await clearDb();
  const ctx = buildTestApp();
  const skills = await setupSkills();
  admin = await makeAdmin(ctx);
  const topics = (...slugs) => slugs.map((slug) => skills[slug].id);

  await published(admin, skills, { title: 'Array Sum', topicIds: topics('arrays-hashing') });
  await published(admin, skills, {
    title: 'Longest Word',
    difficulty: 'MEDIUM',
    topicIds: topics('strings', 'arrays-hashing'),
  });
  const old = await published(admin, skills, { title: 'Old Puzzle', topicIds: topics('strings') });
  await expectData(act(admin, old, 'archive'));
  await createDraft(admin, { title: 'Unfinished (a.*b)', difficulty: 'HARD' });
  // Distinct, known creation times.
  const all = await Challenge.find().sort({ _id: 1 }).lean();
  await Promise.all(
    all.map((c, i) =>
      Challenge.collection.updateOne(
        { _id: c._id },
        { $set: { createdAt: new Date(2026, 0, i + 1) } },
      ),
    ),
  );
});

const list = async (query = '') => {
  const res = await admin.client.get(`${ADMIN}${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const titles = async (query) => (await list(query)).data.map((c) => c.title);

describe('admin challenge list', () => {
  it('shows every status, newest first, without content or test data', async () => {
    const { data, meta } = await list();
    expect(data.map((c) => [c.title, c.status])).toEqual([
      ['Unfinished (a.*b)', 'DRAFT'],
      ['Old Puzzle', 'ARCHIVED'],
      ['Longest Word', 'PUBLISHED'],
      ['Array Sum', 'PUBLISHED'],
    ]);
    expect(meta).toEqual({ limit: 20, nextCursor: null });
    expect(Object.keys(data[0]).sort()).toEqual([
      'createdAt',
      'currentVersion',
      'difficulty',
      'draftVersion',
      'id',
      'publishedAt',
      'skills',
      'slug',
      'status',
      'title',
      'updatedAt',
    ]);
  });

  it.each([
    ['?status=PUBLISHED', ['Longest Word', 'Array Sum']],
    ['?status=ARCHIVED', ['Old Puzzle']],
    ['?difficulty=MEDIUM', ['Longest Word']],
    ['?skill=strings', ['Old Puzzle', 'Longest Word']],
    ['?skill=strings&skill=arrays-hashing', ['Longest Word']],
    ['?skill=strings&skill=strings', ['Old Puzzle', 'Longest Word']],
    ['?skill=strings&status=PUBLISHED&difficulty=MEDIUM', ['Longest Word']],
    ['?skill=no-such-skill', []],
    ['?skill=strings&skill=no-such-skill', []],
    ['?q=SUM', ['Array Sum']],
    ['?q=%20%20longest%20%20%20word%20', ['Longest Word']],
    ['?q=(a.*b)', ['Unfinished (a.*b)']],
    ['?q=.*', ['Unfinished (a.*b)']],
    ['?q=', ['Unfinished (a.*b)', 'Old Puzzle', 'Longest Word', 'Array Sum']],
  ])('filters with %s', async (query, expected) => {
    expect(await titles(query)).toEqual(expected);
  });

  it('pages through with a signed cursor', async () => {
    const seen = [];
    let cursor = null;
    do {
      const page = await list(`?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      seen.push(...page.data.map((c) => c.title));
      cursor = page.meta.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(4);
  });

  it.each([
    '?status=DELETED',
    '?difficulty=easy',
    '?skill=Not%20A%20Slug',
    '?skill=a&skill=b&skill=c&skill=d&skill=e&skill=f',
    '?limit=0',
    '?limit=51',
    `?q=${'x'.repeat(81)}`,
    '?cursor=forged.signature',
    '?sort=title',
    '?q=a&q=b',
  ])('rejects %s', async (query) => {
    const res = await admin.client.get(`${ADMIN}${query}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});
