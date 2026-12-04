import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Organization, StudentProfile, StudentSkill, User } from '@proofwork/shared/models';
import { buildTestApp, clearDb, connectTestDb, disconnectTestDb } from '../../test/helpers.js';
import { evidenceSkills, graded, runEvidence, storedChallenge } from '../../test/evidence.js';
import { makeOrg } from '../../test/organizations.js';
import { findStudentsByEvidence } from '../evidence/discovery.js';
import { visibleStudentStages } from '../students/candidateAccess.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

let ctx;
let skills;
let employer;
let orgId;
let challenges;
beforeEach(async () => {
  await clearDb();
  skills = await evidenceSkills();
  ctx = buildTestApp();
  ({ orgId, owner: employer } = await makeOrg(ctx));
  challenges = [];
  for (const [i, difficulty] of ['EASY', 'EASY', 'MEDIUM', 'HARD'].entries()) {
    challenges.push(
      await storedChallenge({
        difficulty,
        title: `Challenge ${i + 1}`,
        skillIds: [skills.sorting._id],
      }),
    );
  }
});

let people = 0;
/** A student who passed the first `passes` challenges. */
async function candidate(name, passes, { discoverable = true, failed = 0 } = {}) {
  people += 1;
  const user = await User.create({
    email: `zqEMAIL${people}@example.com`,
    passwordHash: 'unused',
    fullName: name,
    role: 'STUDENT',
    emailVerifiedAt: new Date(),
  });
  await StudentProfile.create({
    userId: user._id,
    headline: `${name} headline`,
    education: { institution: 'Anna University', graduationYear: 2027 },
    visibility: { discoverable },
  });
  for (const version of challenges.slice(0, passes)) await graded(user._id, version);
  for (const version of challenges.slice(passes, passes + failed)) {
    await graded(user._id, version, { verdict: 'WRONG_ANSWER' });
  }
  await runEvidence();
  return String(user._id);
}

const search = (query) => employer.client.get(`/api/candidates?${query}`);
const names = async (query) => (await search(query)).body.data.map((c) => c.fullName);
const detail = (id) => employer.client.get(`/api/candidates/${id}`);
const skillOf = (id, slug) => employer.client.get(`/api/candidates/${id}/skills/${slug}`);

describe('GET /api/candidates', () => {
  it('finds at or above the chosen status, most passes first', async () => {
    await candidate('Demo', 4);
    await candidate('Three', 3);
    await candidate('Partial', 1);
    await candidate('Failed', 0, { failed: 2 });

    expect(await names('skill=sorting')).toEqual(['Demo', 'Three']);
    expect(await names('skill=sorting&status=PARTIALLY_DEMONSTRATED')).toEqual([
      'Demo',
      'Three',
      'Partial',
    ]);
    expect(await names('skill=sorting&status=ASSESSED')).toEqual([
      'Demo',
      'Three',
      'Partial',
      'Failed',
    ]);
    const res = await search('skill=sorting&limit=1');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data[0]).toEqual({
      studentId: expect.any(String),
      saved: false,
      fullName: 'Demo',
      headline: 'Demo headline',
      institution: 'Anna University',
      graduationYear: 2027,
      matchedSkills: [
        {
          name: 'sorting',
          slug: 'sorting',
          category: 'Algorithms & Data Structures',
          status: 'DEMONSTRATED',
          uniquePassed: 4,
          lastAssessedAt: expect.any(String),
        },
      ],
    });
    expect(res.text).not.toMatch(/zqEMAIL|submissionId|sourceCode/);
  });

  it('needs every chosen skill, and pages without repeating anyone', async () => {
    for (const n of [4, 4, 3, 3, 3]) await candidate(`P${n}-${people}`, n);
    const seen = [];
    let cursor = '';
    do {
      const res = await search(`skill=sorting&skill=cpp&status=ASSESSED&limit=2${cursor}`);
      expect(res.status).toBe(200);
      seen.push(...res.body.data.map((c) => c.studentId));
      cursor = res.body.meta.nextCursor ? `&cursor=${res.body.meta.nextCursor}` : null;
    } while (cursor);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toHaveLength(5);

    expect((await search('skill=sorting&skill=strings&status=ASSESSED')).body.data).toEqual([]);
    const { nextCursor } = (await search('skill=sorting&limit=1')).body.meta;
    expect((await search(`skill=cpp&cursor=${nextCursor}`)).status).toBe(400);
  });

  it('finds nobody Demonstrated once fewer than 4 challenges are available', async () => {
    await candidate('Demo', 4);
    await storedChallenge({ status: 'DRAFT', skillIds: [skills.sorting._id] });
    expect(await names('skill=sorting')).toEqual(['Demo']);
    const { Challenge } = await import('@proofwork/shared/models');
    await Challenge.collection.updateOne(
      { _id: challenges[0].challengeId },
      { $set: { status: 'ARCHIVED' } },
    );
    expect(await names('skill=sorting')).toEqual([]);
    expect(await names('skill=sorting&status=PARTIALLY_DEMONSTRATED')).toEqual(['Demo']);
  });

  it('refuses a missing, unknown or excessive choice, and unknown parameters', async () => {
    for (const query of [
      '',
      'skill=nothing',
      'skill=a&skill=b&skill=c&skill=d&skill=e&skill=f',
      'skill=sorting&status=CLAIMED',
      'skill=sorting&limit=500',
      'skill=sorting&institution=x',
    ]) {
      expect((await search(query)).status, query).toBe(400);
    }
  });
});

describe('discovery index', () => {
  /** Every value of `field` anywhere in a query plan. */
  const found = (node, field) =>
    node && typeof node === 'object'
      ? Object.entries(node).flatMap(([key, value]) =>
          key === field ? [value] : key === 'rejectedPlans' ? [] : found(value, field),
        )
      : [];

  it('finds students through the discovery index, without a collection scan', async () => {
    await candidate('Demo', 4);
    const plan = await findStudentsByEvidence({
      skillIds: [skills.sorting._id],
      status: 'ASSESSED',
      after: null,
      limit: 21,
      visibility: visibleStudentStages('studentId'),
    }).explain('queryPlanner');
    expect(found(plan, 'indexName')).toContain('skillId_1_uniquePassed_-1_studentId_1_level_1');
    expect(found(plan, 'stage')).not.toContain('COLLSCAN');
  });
});

describe('candidate evidence', () => {
  it('shows passed challenges and counts, and nothing about the work itself', async () => {
    const id = await candidate('Demo', 3, { failed: 1 });
    await StudentSkill.create({ studentId: id, skillId: skills.react._id });

    const profile = await detail(id);
    expect(profile.status).toBe(200);
    expect(Object.keys(profile.body.data).sort()).toEqual([
      'bio',
      'disclaimer',
      'education',
      'fullName',
      'headline',
      'links',
      'location',
      'saved',
      'skills',
      'studentId',
    ]);
    const bySlug = Object.fromEntries(profile.body.data.skills.map((s) => [s.slug, s]));
    expect(bySlug.react).toMatchObject({ claimed: true, status: 'CLAIMED', evidence: null });
    expect(bySlug.sorting).toMatchObject({
      claimed: false,
      status: 'DEMONSTRATED',
      evidence: {
        assessed: 4,
        passed: 3,
        passedByDifficulty: { EASY: 2, MEDIUM: 1, HARD: 0 },
      },
    });

    const work = await skillOf(id, 'sorting');
    expect(work.body.data.challenges.map((c) => c.title).sort()).toEqual([
      'Challenge 1',
      'Challenge 2',
      'Challenge 3',
    ]);
    expect(Object.keys(work.body.data.challenges[0]).sort()).toEqual([
      'difficulty',
      'passedAt',
      'title',
      'versionNumber',
    ]);
    for (const res of [profile, work]) {
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.text).not.toMatch(
        /zqEMAIL|submissionId|evaluationId|sourceCode|verdict|attempts|score|Challenge 4/,
      );
    }
  });

  it('explains each status with the requirements and nothing else', async () => {
    const id = await candidate('Partial', 2);
    await StudentSkill.create({ studentId: id, skillId: skills.react._id });
    const profile = await detail(id);
    const bySlug = Object.fromEntries(profile.body.data.skills.map((s) => [s.slug, s]));
    expect(bySlug.sorting.requirements).toEqual([
      { key: 'UNIQUE_PASSED', required: 3, actual: 2, met: false },
      { key: 'PASSED_MEDIUM_OR_HARD', required: 1, actual: 0, met: false },
      { key: 'AVAILABLE_CHALLENGES', required: 4, actual: 4, met: true },
    ]);
    // A claim-only skill can't be assessed, so nothing is required of it.
    expect(bySlug.react.requirements).toEqual([]);
    expect((await skillOf(id, 'sorting')).body.data.skill.requirements).toEqual(
      bySlug.sorting.requirements,
    );
  });

  it('hides and suspends take effect on the very next request, with one answer for all', async () => {
    const id = await candidate('Demo', 4);
    const hidden = await candidate('Hidden', 4, { discoverable: false });
    expect(await names('skill=sorting')).toEqual(['Demo']);
    const answers = [await detail(hidden), await detail('0123456789abcdef01234567')];
    answers.push(await detail(employer.id));

    await StudentProfile.updateOne({ userId: id }, { 'visibility.discoverable': false });
    expect(await names('skill=sorting')).toEqual([]);
    answers.push(await detail(id), await skillOf(id, 'sorting'));

    await StudentProfile.updateOne({ userId: id }, { 'visibility.discoverable': true });
    await User.updateOne({ _id: id }, { status: 'SUSPENDED' });
    expect(await names('skill=sorting')).toEqual([]);
    answers.push(await detail(id), await skillOf(id, 'sorting'));

    for (const res of answers) {
      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('This candidate is not available.');
    }
  });

  it('stops at once when the organization is suspended', async () => {
    const id = await candidate('Demo', 4);
    await Organization.updateOne({ _id: orgId }, { status: 'SUSPENDED' });
    for (const res of [await search('skill=sorting'), await detail(id)]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ORG_NOT_ACTIVE');
    }
  });
});
