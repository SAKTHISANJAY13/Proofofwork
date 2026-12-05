import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  Challenge,
  ChallengeVersion,
  Skill,
  SkillEvidence,
  StudentSkill,
  Submission,
  User,
} from '@proofwork/shared/models';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createTestClock,
  disconnectTestDb,
  signUp,
} from '../../test/helpers.js';
import { evidenceSkills, graded, runEvidence, storedChallenge } from '../../test/evidence.js';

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
  client = await signUp(ctx, { email: 'guide@example.com' });
  studentId = (await User.findOne({ email: 'guide@example.com' }).lean())._id;
});

const challenge = (over = {}) => storedChallenge({ skillIds: [skills.sorting._id], ...over });
const overview = async () => (await client.get('/api/insights/me')).body.data;
const group = async (slug) => (await overview()).skills.find((s) => s.slug === slug);
const titles = async () => (await overview()).recommendations.map((r) => r.title);

describe('GET /api/insights/me: facts', () => {
  it('calls a skill with no results unknown, not weak', async () => {
    await challenge({ title: 'One' });
    await client.post('/api/students/me/skills', { skillId: String(skills.react._id) });
    expect(await group('sorting')).toMatchObject({
      group: 'NOT_ASSESSED',
      status: null,
      claimed: false,
      assessed: 0,
      available: 1,
      demonstratedReachable: false,
    });
    expect(await group('react')).toMatchObject({ group: 'NOT_ASSESSABLE', status: 'CLAIMED' });
    const [first] = (await overview()).recommendations;
    expect(first.evidence).toContain('That says nothing about what you know');
  });

  it('tells failed, partial and demonstrated apart', async () => {
    const versions = [
      await challenge({ title: 'One' }),
      await challenge({ title: 'Two' }),
      await challenge({ title: 'Three', difficulty: 'MEDIUM' }),
      await challenge({ title: 'Four' }),
    ];
    await graded(studentId, versions[0], { verdict: 'WRONG_ANSWER' });
    await runEvidence();
    expect(await group('sorting')).toMatchObject({ group: 'FAILED', assessed: 1, passed: 0 });

    await graded(studentId, versions[1]);
    await runEvidence();
    expect(await group('sorting')).toMatchObject({ group: 'PARTIAL', assessed: 2, passed: 1 });

    await graded(studentId, versions[2]);
    await graded(studentId, versions[3]);
    await runEvidence();
    expect(await group('sorting')).toMatchObject({ group: 'DEMONSTRATED', passed: 3 });
  });
});

describe('GET /api/insights/me: recommendations', () => {
  it('suggests only open challenges, with the version they have now', async () => {
    await challenge({ title: 'Open' });
    await challenge({ title: 'Archived', status: 'ARCHIVED' });
    await challenge({ title: 'Never published', status: 'DRAFT' });
    const unchecked = await challenge({ title: 'Not validated' });
    await ChallengeVersion.collection.updateOne(
      { _id: unchecked._id },
      { $set: { validatedAt: null } },
    );

    const { recommendations } = await overview();
    expect(recommendations).toEqual([
      expect.objectContaining({
        title: 'Open',
        version: 1,
        difficulty: 'EASY',
        previouslyAttempted: false,
        skills: expect.arrayContaining([{ slug: 'sorting', name: 'sorting' }]),
      }),
    ]);
  });

  it('leaves out passed challenges and marks a retry', async () => {
    const passed = await challenge({ title: 'Passed' });
    const failed = await challenge({ title: 'Failed' });
    await graded(studentId, passed);
    await graded(studentId, failed, { verdict: 'WRONG_ANSWER' });
    await runEvidence();
    const { recommendations } = await overview();
    expect(recommendations.map((r) => r.title)).toEqual(['Failed']);
    expect(recommendations[0].previouslyAttempted).toBe(true);
    expect(recommendations[0].reason).toContain('before without passing');
  });

  it('asks for a harder challenge when only Easy ones have been passed', async () => {
    const easy = await challenge({ title: 'Passed easy' });
    await graded(studentId, easy);
    await runEvidence();
    await challenge({ title: 'Another easy' });
    await challenge({ title: 'A medium', difficulty: 'MEDIUM' });
    expect((await titles())[0]).toBe('A medium');
  });

  it('is capped, and gives different skills a turn', async () => {
    for (let i = 0; i < 7; i += 1) await challenge({ title: `Sorting ${i}` });
    await challenge({ title: 'Strings one', skillIds: [skills.strings._id] });
    const suggested = await titles();
    expect(suggested).toHaveLength(5);
    expect(suggested).toContain('Strings one');
  });

  it('changes nothing', async () => {
    await graded(studentId, await challenge(), { verdict: 'WRONG_ANSWER' });
    await runEvidence();
    const snapshot = async () =>
      JSON.stringify(
        await Promise.all(
          [SkillEvidence, Submission, StudentSkill, Challenge, Skill].map((m) =>
            m.find({}).sort({ _id: 1 }).lean(),
          ),
        ),
      );
    const before = await snapshot();
    await overview();
    expect(await snapshot()).toBe(before);
  });
});

describe('GET /api/insights/me: access', () => {
  it('returns nothing of another student and takes no id', async () => {
    const version = await challenge({ title: 'Mine' });
    await graded(studentId, version, { verdict: 'WRONG_ANSWER' });
    await runEvidence();
    const other = await signUp(ctx, { email: 'other@example.com' });
    const theirs = (await other.get('/api/insights/me')).body.data;
    expect(theirs.skills.every((s) => s.assessed === 0)).toBe(true);
    expect((await client.get(`/api/insights/me?studentId=${studentId}`)).status).toBe(400);
  });

  it('is not cached and carries no internal ids', async () => {
    const version = await challenge();
    await graded(studentId, version);
    await runEvidence();
    const res = await client.get('/api/insights/me');
    expect(res.headers['cache-control']).toBe('no-store');
    for (const id of [studentId, version._id, version.challengeId, skills.sorting._id]) {
      expect(res.text).not.toContain(String(id));
    }
    expect(res.body.data.ai).toEqual({ state: 'UNAVAILABLE', consented: false });
  });
});
