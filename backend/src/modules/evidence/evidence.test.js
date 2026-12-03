import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EvidenceState, Skill, StudentSkill, User } from '@proofwork/shared/models';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  createTestClock,
  disconnectTestDb,
  signUp,
} from '../../test/helpers.js';
import {
  evidenceSkills,
  graded,
  queuedFor,
  runEvidence,
  settle,
  storedChallenge,
} from '../../test/evidence.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

let ctx;
let skills;
let client;
let studentId;
beforeEach(async () => {
  await clearDb();
  skills = await evidenceSkills();
  ctx = buildTestApp({ clock: createTestClock() });
  client = await signUp(ctx, { email: 'ev@example.com' });
  studentId = (await User.findOne({ email: 'ev@example.com' }).lean())._id;
});

const challenge = (over = {}) => storedChallenge({ skillIds: [skills.sorting._id], ...over });
const claim = (skill) => client.post('/api/students/me/skills', { skillId: String(skill._id) });
const summary = async () => (await client.get('/api/evidence/me')).body.data;
const entry = async (slug) => (await summary()).skills.find((s) => s.skill.slug === slug);
const detail = (slug, query = '') => client.get(`/api/evidence/me/skills/${slug}${query}`);

async function fourChallenges() {
  return [
    await challenge({ title: 'One' }),
    await challenge({ title: 'Two' }),
    await challenge({ title: 'Three', difficulty: 'MEDIUM' }),
    await challenge({ title: 'Four' }),
  ];
}

describe('GET /api/evidence/me', () => {
  it('starts empty, then shows a claim with every requirement unmet', async () => {
    expect(await summary()).toMatchObject({
      rulesVersion: 'v1',
      calculation: { pending: false, delayed: false, calculatedAt: null },
      skills: [],
    });
    await claim(skills.sorting);
    await claim(skills.react);
    expect(await entry('sorting')).toMatchObject({
      claimed: true,
      status: 'CLAIMED',
      evidence: null,
      available: 0,
      requirements: [
        { key: 'UNIQUE_PASSED', required: 3, actual: 0, met: false },
        { key: 'PASSED_MEDIUM_OR_HARD', required: 1, actual: 0, met: false },
        { key: 'AVAILABLE_CHALLENGES', required: 4, actual: 0, met: false },
      ],
    });
    expect(await entry('react')).toMatchObject({ status: 'CLAIMED', requirements: [] });
  });

  it('says when a result is still being counted, and when that is delayed', async () => {
    await settle(await queuedFor(studentId, await challenge()));
    expect((await summary()).calculation).toMatchObject({ pending: true, delayed: false });
    await EvidenceState.updateOne(
      { studentId },
      { failures: 2, lastError: { name: 'zqERRORzq', code: null, at: new Date() } },
    );
    const delayed = await client.get('/api/evidence/me');
    expect(delayed.body.data.calculation).toMatchObject({ pending: true, delayed: true });
    expect(delayed.text).not.toContain('zqERRORzq');
    await runEvidence();
    expect((await summary()).calculation).toMatchObject({
      pending: false,
      delayed: false,
      calculatedAt: expect.any(String),
    });
  });

  it('shows the same status everywhere, claimed or not, and follows availability', async () => {
    const [one, two, three] = [
      await challenge(),
      await challenge(),
      await challenge({
        difficulty: 'MEDIUM',
      }),
    ];
    for (const version of [one, two, three]) await graded(studentId, version);
    await runEvidence();

    // Never claimed: still shown to its owner, as evidence (E2).
    expect(await entry('sorting')).toMatchObject({
      claimed: false,
      status: 'PARTIALLY_DEMONSTRATED',
      available: 3,
      evidence: { assessed: 3, passed: 3, passedMediumOrHard: 1, stale: false },
    });
    const claimed = await claim(skills.sorting);
    expect(claimed.body.data.evidenceStatus).toBe('PARTIALLY_DEMONSTRATED');

    await challenge();
    expect((await entry('sorting')).status).toBe('DEMONSTRATED');
    const list = (await client.get('/api/students/me/skills')).body.data;
    expect(list.map((c) => c.evidenceStatus)).toEqual(['DEMONSTRATED']);

    const link = await client.post('/api/students/me/public-link');
    const anon = await createClient(ctx.app).init();
    const page = await anon.get('/api/public/profile', {
      headers: { 'X-Profile-Token': link.body.data.urlPath.split('#')[1] },
    });
    expect(page.body.data.claimedSkills).toEqual([
      { name: 'sorting', category: 'Algorithms & Data Structures', evidenceStatus: 'DEMONSTRATED' },
    ]);
    expect(page.body.data.disclaimer).toMatch(/not proctored/);
  });

  it('accepts no status, count or student from the caller', async () => {
    for (const query of ['?status=DEMONSTRATED', '?studentId=0123456789abcdef01234567']) {
      expect((await client.get(`/api/evidence/me${query}`)).status).toBe(400);
    }
    const res = await client.post('/api/students/me/skills', {
      skillId: String(skills.sorting._id),
      evidenceStatus: 'DEMONSTRATED',
    });
    expect(res.status).toBe(400);
    expect(await StudentSkill.countDocuments()).toBe(0);
  });

  it('is never cached', async () => {
    await claim(skills.sorting);
    for (const res of [await client.get('/api/evidence/me'), await detail('sorting')]) {
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });
});

describe('GET /api/evidence/me/skills/:slug', () => {
  it('lists the caller’s own work, one entry per challenge, newest first, in pages', async () => {
    const versions = await fourChallenges();
    let minute = 0;
    for (const version of versions.slice(0, 3)) {
      const now = new Date(Date.UTC(2026, 0, 1, 0, (minute += 1)));
      await graded(studentId, version, { now, verdict: 'WRONG_ANSWER' });
      await graded(studentId, version, { now: new Date(now.getTime() + 1000) });
    }
    await runEvidence();

    const first = await detail('sorting', '?limit=2');
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ status: 'DEMONSTRATED', claimed: false });
    expect(first.body.data.contributions.map((c) => c.challenge.title)).toEqual(['Three', 'Two']);
    expect(first.body.data.contributions[0]).toMatchObject({
      challenge: { slug: versions[2].slug, open: true },
      difficulty: 'MEDIUM',
      versionNumber: 1,
      passed: true,
      verdict: 'ACCEPTED',
      attempts: 2,
      submissionId: expect.stringMatching(/^[a-f0-9]{24}$/),
    });
    expect(Object.keys(first.body.data.contributions[0]).sort()).toEqual([
      'attempts',
      'challenge',
      'completedAt',
      'difficulty',
      'firstPassedAt',
      'passed',
      'submissionId',
      'submittedAt',
      'verdict',
      'versionNumber',
    ]);

    const second = await detail('sorting', `?limit=2&cursor=${first.body.meta.nextCursor}`);
    expect(second.body.data.contributions.map((c) => c.challenge.title)).toEqual(['One']);
    expect(second.body.meta.nextCursor).toBeNull();

    // A cursor belongs to one skill, and can't be edited.
    const other = await detail('cpp', `?cursor=${first.body.meta.nextCursor}`);
    expect(other.status).toBe(400);
    expect((await detail('sorting', '?cursor=abc.def')).status).toBe(400);
    expect((await detail('sorting', '?limit=500')).status).toBe(400);
  });

  it('answers the same 404 for an unknown skill and for one with nothing of the caller’s', async () => {
    await graded(studentId, await challenge());
    await runEvidence();
    const stranger = await signUp(ctx, { email: 'other@example.com' });
    for (const res of [
      await stranger.get('/api/evidence/me/skills/sorting'),
      await detail('strings'),
      await detail('no-such-skill'),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
    expect((await stranger.get('/api/evidence/me')).body.data.skills).toEqual([]);
  });

  it('marks old evidence as stale without lowering it', async () => {
    await graded(studentId, await challenge(), { now: new Date('2020-01-01T00:00:00Z') });
    await runEvidence();
    expect(await entry('sorting')).toMatchObject({
      status: 'PARTIALLY_DEMONSTRATED',
      evidence: { stale: true },
    });
  });

  it('keeps showing a retired skill', async () => {
    await graded(studentId, await challenge());
    await runEvidence();
    await Skill.updateOne(
      { _id: skills.sorting._id },
      { status: 'INACTIVE', retiredAt: new Date(), availabilityAtRetirement: 1 },
    );
    expect(await entry('sorting')).toMatchObject({
      skill: { active: false },
      status: 'PARTIALLY_DEMONSTRATED',
      available: 1,
    });
  });
});

describe('GET /api/evidence/me totals', () => {
  const totals = async () => (await summary()).totals;
  const none = { claimed: 0, assessed: 0, demonstrated: 0, passedChallenges: 0 };

  it('is all zero for an empty account, and a claim is only a claim', async () => {
    expect(await totals()).toEqual(none);
    await claim(skills.sorting);
    await claim(skills.react);
    expect(await totals()).toEqual({ ...none, claimed: 2 });
  });

  it('counts failed work as assessed, never as passed or claimed', async () => {
    await graded(studentId, await challenge(), { verdict: 'WRONG_ANSWER' });
    await runEvidence();
    // The topic and the language it was written in.
    expect(await totals()).toEqual({ ...none, assessed: 2 });
  });

  it('counts a challenge once, however many skills and attempts it has', async () => {
    const version = await challenge({ skillIds: [skills.sorting._id, skills.strings._id] });
    await graded(studentId, version, { verdict: 'WRONG_ANSWER' });
    await graded(studentId, version);
    await graded(studentId, version);
    await runEvidence();
    expect(await totals()).toEqual({ ...none, assessed: 3, passedChallenges: 1 });
  });

  it('counts demonstrated skills as the derived status says', async () => {
    for (const version of await fourChallenges()) await graded(studentId, version);
    await runEvidence();
    await claim(skills.sorting);
    const data = await summary();
    expect(data.totals).toEqual({
      claimed: 1,
      assessed: 2,
      demonstrated: data.skills.filter((s) => s.status === 'DEMONSTRATED').length,
      passedChallenges: 4,
    });
    expect(data.totals.demonstrated).toBeGreaterThan(0);
  });

  it('ignores work that has no result', async () => {
    await queuedFor(studentId, await challenge());
    await runEvidence();
    expect(await totals()).toEqual(none);
  });

  it('counts only the caller’s own work', async () => {
    await graded(studentId, await challenge());
    await runEvidence();
    const stranger = await signUp(ctx, { email: 'other@example.com' });
    expect((await stranger.get('/api/evidence/me')).body.data.totals).toEqual(none);
  });
});
