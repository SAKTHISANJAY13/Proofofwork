import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AuditLog,
  Challenge,
  ChallengeTestCase,
  ChallengeVersion,
  Skill,
} from '@proofwork/shared/models';
import { CHALLENGE_LIMITS as LIMITS } from '@proofwork/shared/constants';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';
import {
  ADMIN,
  COMPLETE,
  addTest,
  createDraft,
  editDraft,
  expectData,
  get,
  makeAdmin,
  publish,
  publishableDraft,
  setupSkills,
  url,
} from '../../test/challenges.js';

/** Creating challenges and editing their drafts (A2, A5 and the test routes). */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);

let ctx;
let admin;
let skills;
beforeEach(async () => {
  await clearDb();
  ctx = buildTestApp();
  skills = await setupSkills();
  admin = await makeAdmin(ctx);
});

const slugsOf = (list) => list.map((s) => s.slug);
const invalid = (res, path) => {
  expect(res.status, JSON.stringify(res.body)).toBe(400);
  expect(res.body.error.code).toBe('VALIDATION_ERROR');
  if (path) expect(res.body.error.details.map((d) => d.path)).toContain(path);
};

describe('creating a challenge', () => {
  it('needs only a title and a difficulty, and starts as draft version 1', async () => {
    const challenge = await createDraft(admin, { title: '  Two   Sum  ' });
    expect(challenge).toMatchObject({
      slug: 'two-sum',
      status: 'DRAFT',
      title: 'Two Sum',
      difficulty: 'EASY',
      revision: 1,
      currentVersion: null,
      draftVersion: 1,
      current: null,
      publishedAt: null,
      draft: {
        number: 1,
        state: 'DRAFT',
        statement: '',
        limits: { timeLimitMs: 1000, memoryLimitMb: 256 },
        languages: ['cpp17'],
        tests: [],
        referenceSolution: null,
        validatedAt: null,
      },
    });
    // The umbrella skill is always added (P6-8).
    expect(slugsOf(challenge.skills)).toEqual(['dsa']);
    expect(challenge.history.map((h) => h.action)).toEqual(['CHALLENGE_CREATED']);
  });

  it('stores every field it is given, with the chosen topics and then DSA', async () => {
    const challenge = await createDraft(admin, {
      ...COMPLETE,
      slug: 'a-plus-b',
      topicIds: [skills.strings.id, skills['arrays-hashing'].id],
      limits: { timeLimitMs: 2000 },
      referenceSolution: { language: 'cpp17', sourceCode: 'int main() {\r\n}\r\n' },
    });
    expect(challenge.slug).toBe('a-plus-b');
    expect(slugsOf(challenge.draft.skills)).toEqual(['strings', 'arrays-hashing', 'dsa']);
    expect(challenge.draft.limits).toEqual({ timeLimitMs: 2000, memoryLimitMb: 256 });
    expect(challenge.draft.referenceSolution).toEqual({
      language: 'cpp17',
      sourceCode: 'int main() {\n}\n',
    });
    expect(challenge.draft.constraints).toBe(COMPLETE.constraints);
  });

  it('makes the address unique, but never changes one the admin chose', async () => {
    const first = await createDraft(admin, { title: 'Same Name' });
    const second = await createDraft(admin, { title: 'Same Name' });
    expect(first.slug).toBe('same-name');
    expect(second.slug).toMatch(/^same-name-[a-f0-9]{6}$/);

    const res = await admin.client.post(ADMIN, {
      title: 'Another',
      difficulty: 'EASY',
      slug: 'same-name',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect(await Challenge.countDocuments()).toBe(2);
    expect(await ChallengeVersion.countDocuments()).toBe(2);
  });

  it('copes with a title that has no Latin letters', async () => {
    expect((await createDraft(admin, { title: '数组求和' })).slug).toBe('challenge');
  });

  it.each([
    ['a missing title', { title: undefined }, 'title'],
    ['a short title', { title: 'ab' }, 'title'],
    ['a long title', { title: 'x'.repeat(LIMITS.TITLE_MAX + 1) }, 'title'],
    ['no difficulty', { difficulty: undefined }, 'difficulty'],
    ['an unknown difficulty', { difficulty: 'TRIVIAL' }, 'difficulty'],
    ['a bad address', { slug: 'Not A Slug' }, 'slug'],
    ['a long statement', { statement: 'x'.repeat(LIMITS.STATEMENT_MAX + 1) }, 'statement'],
    ['a long section', { constraints: 'x'.repeat(LIMITS.SECTION_MAX + 1) }, 'constraints'],
    ['a short time limit', { limits: { timeLimitMs: 99 } }, 'limits.timeLimitMs'],
    ['a long time limit', { limits: { timeLimitMs: 5001 } }, 'limits.timeLimitMs'],
    ['a fractional time limit', { limits: { timeLimitMs: 100.5 } }, 'limits.timeLimitMs'],
    ['too little memory', { limits: { memoryLimitMb: 15 } }, 'limits.memoryLimitMb'],
    ['too much memory', { limits: { memoryLimitMb: 513 } }, 'limits.memoryLimitMb'],
    ['an unknown language', { languages: ['python'] }, 'languages.0'],
    ['no language', { languages: [] }, 'languages'],
    [
      'a large reference solution',
      { referenceSolution: { language: 'cpp17', sourceCode: 'é'.repeat(40_000) } },
      'referenceSolution.sourceCode',
    ],
    ['a malformed topic id', { topicIds: ['dsa'] }, 'topicIds.0'],
  ])('rejects %s', async (_label, change, path) => {
    invalid(await admin.client.post(ADMIN, { ...COMPLETE, ...change }), path);
    expect(await Challenge.countDocuments()).toBe(0);
  });

  it.each(['status', 'skillIds', 'revision', 'tests', 'publishedAt', 'currentVersionId'])(
    'never accepts %s',
    async (field) => {
      invalid(await admin.client.post(ADMIN, { ...COMPLETE, [field]: 'x' }));
    },
  );

  describe('topics', () => {
    const create = (topicIds) => admin.client.post(ADMIN, { ...COMPLETE, topicIds });

    it('accepts only TOPIC skills: not the language, umbrella or claim-only ones', async () => {
      for (const slug of ['cpp', 'dsa', 'react']) {
        invalid(await create([skills[slug].id]), 'topicIds');
      }
      invalid(await create(['0123456789abcdef01234567']), 'topicIds');
    });

    it('accepts at most five, each once', async () => {
      const six = [
        'arrays-hashing',
        'strings',
        'sorting-binary-search',
        'two-pointers-sliding-window',
        'linear-data-structures',
        'trees-graphs',
      ].map((slug) => skills[slug].id);
      invalid(await create(six), 'topicIds');
      invalid(await create([six[0], six[0]]), 'topicIds');
      expect((await create(six.slice(0, 5))).status).toBe(201);
    });

    it('refuses a retired topic', async () => {
      await Skill.updateOne({ _id: skills.strings.id }, { status: 'INACTIVE' });
      const res = await create([skills.strings.id]);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SKILL_INACTIVE');
      expect(await Challenge.countDocuments()).toBe(0);
    });
  });
});

describe('editing a draft', () => {
  it('changes only what is sent, bumps the revision and keeps lists in step', async () => {
    const created = await createDraft(admin, { ...COMPLETE, limits: { memoryLimitMb: 128 } });
    const edited = await editDraft(admin, created, {
      title: 'Add Them',
      difficulty: 'MEDIUM',
      slug: 'add-them',
      limits: { timeLimitMs: 500 },
    });
    expect(edited).toMatchObject({
      revision: 2,
      slug: 'add-them',
      title: 'Add Them',
      difficulty: 'MEDIUM',
      draft: {
        statement: COMPLETE.statement,
        limits: { timeLimitMs: 500, memoryLimitMb: 128 },
      },
    });
    expect((await Challenge.findById(created.id).lean()).listing.titleKey).toBe('add them');
  });

  it('can empty a section and remove the reference solution', async () => {
    const created = await createDraft(admin, {
      ...COMPLETE,
      referenceSolution: { language: 'cpp17', sourceCode: 'x' },
    });
    const edited = await editDraft(admin, created, { statement: '', referenceSolution: null });
    expect(edited.draft.statement).toBe('');
    expect(edited.draft.referenceSolution).toBeNull();
  });

  it('refuses an old revision, changing nothing', async () => {
    const created = await createDraft(admin);
    await editDraft(admin, created, { title: 'First edit' });
    const res = await admin.client.patch(url(created, '/draft'), {
      revision: created.revision,
      title: 'Second edit',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STALE_REVISION');
    expect((await get(admin, created)).title).toBe('First edit');
  });

  it('needs a revision and at least one change', async () => {
    const created = await createDraft(admin);
    invalid(await admin.client.patch(url(created, '/draft'), { revision: 1 }));
    invalid(await admin.client.patch(url(created, '/draft'), { title: 'No revision' }), 'revision');
    invalid(await admin.client.patch(url(created, '/draft'), { revision: 1, status: 'PUBLISHED' }));
  });

  it('refuses a taken address', async () => {
    await createDraft(admin, { title: 'Taken' });
    const other = await createDraft(admin, { title: 'Other' });
    const res = await admin.client.patch(url(other, '/draft'), { revision: 1, slug: 'taken' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    // The whole change rolled back, so the revision is unchanged.
    expect((await get(admin, other)).revision).toBe(1);
  });

  it('keeps a topic that was retired after tagging, but not a newly added one', async () => {
    const created = await createDraft(admin, { ...COMPLETE, topicIds: [skills.strings.id] });
    await Skill.updateMany(
      { slug: { $in: ['strings', 'dynamic-programming'] } },
      { status: 'INACTIVE' },
    );

    const kept = await editDraft(admin, created, {
      title: 'Still editable',
      topicIds: [skills.strings.id],
    });
    expect(kept.publishIssues).toContainEqual({
      path: 'topicIds',
      message: 'Remove retired skills.',
    });
    const res = await admin.client.patch(url(kept, '/draft'), {
      revision: kept.revision,
      topicIds: [skills.strings.id, skills['dynamic-programming'].id],
    });
    expect(res.body.error.code).toBe('SKILL_INACTIVE');
  });

  it('answers 404 for a challenge that does not exist', async () => {
    const res = await admin.client.patch(`${ADMIN}/0123456789abcdef01234567/draft`, {
      revision: 1,
      title: 'Nothing here',
    });
    expect(res.status).toBe(404);
  });
});

describe('test cases', () => {
  const post = (challenge, test) =>
    admin.client.post(url(challenge, '/draft/tests'), {
      revision: challenge.revision,
      visibility: 'HIDDEN',
      input: 'in',
      expectedOutput: 'out',
      ...test,
    });

  /** The whole record, as the admin API returns it. */
  const read = (challenge, testId, number = 1) =>
    expectData(admin.client.get(url(challenge, `/versions/${number}/tests/${testId}`)));

  it('keeps the data exactly, except that line endings become "\\n"', async () => {
    const draft = await createDraft(admin);
    const added = await addTest(admin, draft, {
      input: '  3\r\n1 2 3  \r\n\t\r\n',
      expectedOutput: '6 \n\n',
    });
    expect(await read(added, added.testCaseId)).toEqual({
      id: added.testCaseId,
      visibility: 'HIDDEN',
      input: '  3\n1 2 3  \n\t\n',
      expectedOutput: '6 \n\n',
      explanation: null,
    });
    expect(added.revision).toBe(2);
    expect(added.draft.tests).toEqual([
      expect.objectContaining({ order: 1, visibility: 'HIDDEN', inputBytes: 14, outputBytes: 4 }),
    ]);
  });

  it('accepts an empty input and output', async () => {
    const draft = await createDraft(admin);
    await addTest(admin, draft, { input: '', expectedOutput: '' });
  });

  it('shows only the start of large data in lists', async () => {
    const draft = await createDraft(admin);
    const added = await addTest(admin, draft, {
      input: 'é'.repeat(1000),
      expectedOutput: 'z'.repeat(1000),
    });
    const [test] = added.draft.tests;
    expect(test.inputPreview).toBe('é'.repeat(LIMITS.PREVIEW_CHARS));
    expect(test.outputPreview).toHaveLength(LIMITS.PREVIEW_CHARS);
    expect(test.inputBytes).toBe(2000);
  });

  it.each([
    ['a null character', { input: 'a\u0000b' }, 'input'],
    ['an escape character', { expectedOutput: 'a\u001Bb' }, 'expectedOutput'],
    ['an input over 1 MB in bytes', { input: 'é'.repeat(524_289) }, 'input'],
    ['a missing output', { expectedOutput: undefined }, 'expectedOutput'],
    ['an unknown visibility', { visibility: 'SECRET' }, 'visibility'],
    [
      'a public input over 16 KB',
      { visibility: 'PUBLIC', input: 'x'.repeat(LIMITS.PUBLIC_TEST_BYTES_MAX + 1) },
      'input',
    ],
    ['an explanation on a hidden test', { explanation: 'why' }, 'explanation'],
    ['an unknown field', { order: 1 }, undefined],
  ])('rejects %s, without repeating the data', async (_label, change, path) => {
    const draft = await createDraft(admin);
    const res = await post(draft, { input: 'MARKER-in', ...change });
    invalid(res, path);
    expect(JSON.stringify(res.body)).not.toContain('MARKER');
    expect(await ChallengeTestCase.countDocuments()).toBe(0);
  });

  it('accepts exactly 1 MB of input and output', async () => {
    const draft = await createDraft(admin);
    const max = LIMITS.TEST_BYTES_MAX;
    await addTest(admin, draft, { input: '\n'.repeat(max), expectedOutput: 'y'.repeat(max) });
  });

  it('rejects a second test with the same input, even with another output', async () => {
    const draft = await addTest(admin, await createDraft(admin), { input: '5\n' });
    const res = await post(draft, { input: '5\r\n', expectedOutput: 'different' });
    invalid(res, 'input');
    expect(await ChallengeTestCase.countDocuments()).toBe(1);
  });

  /** Fill the draft with references without storing that much data. */
  async function fill(challenge, count, ref = {}) {
    const versionId = (await Challenge.findById(challenge.id).lean()).draftVersionId;
    const tests = Array.from({ length: count }, (_, i) => ({
      testCaseId: versionId,
      visibility: 'HIDDEN',
      inputHash: `filler-${i}`,
      inputBytes: 1,
      outputBytes: 1,
      ...ref,
    }));
    await ChallengeVersion.collection.updateOne({ _id: versionId }, { $set: { tests } });
  }

  it.each([
    ['a 51st test', LIMITS.TESTS_MAX, {}, {}],
    [
      'an 11th public test',
      LIMITS.PUBLIC_TESTS_MAX,
      { visibility: 'PUBLIC' },
      { visibility: 'PUBLIC' },
    ],
    ['more than 20 MB of input', 20, { inputBytes: LIMITS.TEST_BYTES_MAX }, {}],
  ])('refuses %s', async (_label, count, ref, change) => {
    const draft = await createDraft(admin);
    await fill(draft, count, ref);
    const res = await post(draft, change);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TEST_LIMIT');
    expect(await ChallengeTestCase.countDocuments()).toBe(0);
  });

  it('allows a 50th test', async () => {
    const draft = await createDraft(admin);
    await fill(draft, LIMITS.TESTS_MAX - 1);
    expect((await post(draft, {})).status).toBe(201);
  });

  it('replacing writes a new record in the same position and drops the unused one', async () => {
    let draft = await publishableDraft(admin, skills);
    const [first, second] = draft.draft.tests.map((t) => t.id);
    const replaced = await expectData(
      admin.client.put(url(draft, `/draft/tests/${first}`), {
        revision: draft.revision,
        visibility: 'PUBLIC',
        input: '1 2\n', // the same input as the test it replaces is not a duplicate
        expectedOutput: '3',
      }),
    );
    expect(replaced.testCaseId).not.toBe(first);
    expect(replaced.draft.tests.map((t) => t.id)).toEqual([replaced.testCaseId, second]);
    expect(await ChallengeTestCase.exists({ _id: first })).toBeNull();
    draft = replaced;
    expect((await read(draft, replaced.testCaseId)).explanation).toBeNull();
  });

  it('removes a test and deletes its record', async () => {
    const draft = await publishableDraft(admin, skills);
    const [first, second] = draft.draft.tests.map((t) => t.id);
    const after = await expectData(
      admin.client.del(url(draft, `/draft/tests/${first}`), { revision: draft.revision }),
    );
    expect(after.draft.tests.map((t) => t.id)).toEqual([second]);
    expect(await ChallengeTestCase.countDocuments()).toBe(1);
  });

  it('reorders, and only with exactly the current tests', async () => {
    const draft = await publishableDraft(admin, skills);
    const [a, b] = draft.draft.tests.map((t) => t.id);
    const order = (testIds, revision = draft.revision) =>
      admin.client.put(url(draft, '/draft/test-order'), { revision, testIds });

    for (const wrong of [[a], [a, a], [a, b, b], [a, '0123456789abcdef01234567'], []]) {
      invalid(await order(wrong), 'testIds');
    }
    const after = await expectData(order([b, a]));
    expect(after.draft.tests.map((t) => [t.id, t.order])).toEqual([
      [b, 1],
      [a, 2],
    ]);
    expect(await ChallengeTestCase.countDocuments()).toBe(2);
  });

  it("answers 404 for another challenge's test, through any route", async () => {
    const mine = await publishableDraft(admin, skills);
    const other = await publishableDraft(admin, skills, { title: 'Other one' });
    const foreign = other.draft.tests[0].id;
    const body = { revision: mine.revision, visibility: 'HIDDEN', input: 'x', expectedOutput: 'y' };

    expect((await admin.client.get(url(mine, `/versions/1/tests/${foreign}`))).status).toBe(404);
    expect((await admin.client.put(url(mine, `/draft/tests/${foreign}`), body)).status).toBe(404);
    const removal = await admin.client.del(url(mine, `/draft/tests/${foreign}`), {
      revision: mine.revision,
    });
    expect(removal.status).toBe(404);
    expect((await get(admin, other)).draft.tests).toHaveLength(2);
  });

  it('every change is audited by id and visibility, never with content', async () => {
    let draft = await publishableDraft(admin, skills);
    const [a, b] = draft.draft.tests.map((t) => t.id);
    draft = await expectData(
      admin.client.put(url(draft, '/draft/test-order'), {
        revision: draft.revision,
        testIds: [b, a],
      }),
    );
    expect(draft.history.map((h) => h.change)).toEqual(['reordered', 'added', 'added', null]);
    const entries = await AuditLog.find({ targetType: 'CHALLENGE' }).lean();
    expect(entries.every((e) => String(e.actorId) === admin.id && e.role === 'ADMIN')).toBe(true);
    const text = JSON.stringify(entries);
    for (const content of ['40 2', 'One plus two', 'integers', 'Sum Two']) {
      expect(text).not.toContain(content);
    }
  });

  it('none of the test routes work once there is no draft', async () => {
    const challenge = await publish(admin, await publishableDraft(admin, skills));
    const res = await post(challenge, {});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });
});

describe('request bodies', () => {
  it('admin challenge routes take bodies up to 5 MB, and no more', async () => {
    const draft = await createDraft(admin);
    const big = (size) => ({
      revision: 1,
      visibility: 'HIDDEN',
      input: 'x'.repeat(size),
      expectedOutput: '',
    });
    // Over every limit: refused by the parser, before validation.
    const tooLarge = await admin.client.post(url(draft, '/draft/tests'), big(5 * 1024 * 1024));
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    const accepted = await admin.client.post(url(draft, '/draft/tests'), big(500_000));
    expect(accepted.status).toBe(201);
  });

  it('are not read for anyone but an administrator', async () => {
    const student = await seedUser(ctx, { email: 'student@example.com', role: 'STUDENT' });
    const anonymous = await createClient(ctx.app).init();
    const body = { padding: 'x'.repeat(200_000) };
    // 401/403 rather than 413: the size was never looked at.
    expect((await anonymous.post(ADMIN, body)).status).toBe(401);
    expect((await student.client.post(ADMIN, body)).status).toBe(403);
  });

  it('keep the 100 KB limit everywhere else, however the path is spelled', async () => {
    const body = { padding: 'x'.repeat(200_000) };
    for (const path of ['/api/skills', '/API/ADMIN/CHALLENGES', '/api/admin/challengesX']) {
      const res = await admin.client.post(path, body);
      expect(res.status, path).toBe(413);
    }
  });

  it('admin responses are never cached', async () => {
    const draft = await createDraft(admin);
    for (const path of [ADMIN, url(draft), url(draft, '/versions/1')]) {
      const res = await admin.client.get(path);
      expect(res.headers['cache-control'], path).toBe('no-store');
    }
  });
});
