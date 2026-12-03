import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Challenge, SkillEvidence } from '@proofwork/shared/models';
import { deriveStatus, rulesFor } from '@proofwork/shared/evidence';
import { loadAvailability } from '../modules/challenges/evidenceAccess.js';
import { clearDb, connectTestDb, disconnectTestDb } from './helpers.js';
import { evidenceSkills, graded, newId, runEvidence, storedVersion } from './evidence.js';

/** How a stored result's status moves as challenges change (docs/evidence-rules.md). */

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

let skills;
let student;
beforeEach(async () => {
  await clearDb();
  skills = await evidenceSkills();
  student = newId();
});

async function publish({ status = 'PUBLISHED', ...options } = {}) {
  const version = await storedVersion({ skillIds: [skills.sorting._id], ...options });
  await Challenge.collection.insertOne({
    _id: version.challengeId,
    slug: `c-${version.challengeId}`,
    status,
    currentVersionId: version._id,
  });
  return version;
}

const sortingRow = () =>
  SkillEvidence.findOne({ studentId: student, skillId: skills.sorting._id }).lean();

async function statusOfSorting() {
  const row = await sortingRow();
  const available = (await loadAvailability()).get(String(skills.sorting._id));
  return deriveStatus({
    claimed: true,
    facts: row,
    available,
    rules: rulesFor(row?.rulesVersion ?? 'v1'),
  });
}

/** Three passes, one of them Medium. */
async function passThree() {
  const versions = [await publish(), await publish(), await publish({ difficulty: 'MEDIUM' })];
  for (const version of versions) await graded(student, version);
  await runEvidence();
  return versions;
}

describe('challenge changes', () => {
  it('a fourth published challenge makes it Demonstrated with nothing recalculated', async () => {
    await passThree();
    expect(await statusOfSorting()).toBe('PARTIALLY_DEMONSTRATED');
    const before = await sortingRow();

    await publish();
    expect(await runEvidence()).toBe(0);
    expect(await statusOfSorting()).toBe('DEMONSTRATED');
    expect(await sortingRow()).toEqual(before);
  });

  it('a draft or an unvalidated current version does not count', async () => {
    await passThree();
    await publish({ status: 'DRAFT' });
    await publish({ validated: false });
    expect(await statusOfSorting()).toBe('PARTIALLY_DEMONSTRATED');
  });

  it('archiving lowers availability but keeps the passes', async () => {
    const [first] = await passThree();
    await publish();
    await Challenge.collection.updateOne(
      { _id: first.challengeId },
      { $set: { status: 'ARCHIVED' } },
    );
    expect(await statusOfSorting()).toBe('PARTIALLY_DEMONSTRATED');
    expect((await sortingRow()).uniquePassed).toBe(3);
  });

  it('a new version changes neither the old evidence nor which skills it counted for', async () => {
    const [first] = await passThree();
    const next = await storedVersion({
      challengeId: first.challengeId,
      number: 2,
      difficulty: 'HARD',
      skillIds: [skills.strings._id],
    });
    await Challenge.collection.updateOne(
      { _id: first.challengeId },
      { $set: { currentVersionId: next._id } },
    );

    expect((await sortingRow()).byDifficulty.EASY.passed).toBe(2);
    expect(
      await SkillEvidence.exists({ studentId: student, skillId: skills.strings._id }),
    ).toBeNull();

    // Passing the new version counts for its tags, and not twice for the language.
    await graded(student, next);
    await runEvidence();
    expect(
      await SkillEvidence.findOne({ studentId: student, skillId: skills.strings._id }).lean(),
    ).toMatchObject({ uniquePassed: 1 });
    expect((await sortingRow()).uniquePassed).toBe(3);
    expect(
      await SkillEvidence.findOne({ studentId: student, skillId: skills.cpp._id }).lean(),
    ).toMatchObject({ uniquePassed: 3 });
  });
});
