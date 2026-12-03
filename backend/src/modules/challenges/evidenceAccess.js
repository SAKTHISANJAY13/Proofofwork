import { Challenge, ChallengeVersion, Skill } from '@proofwork/shared/models';
import { CHALLENGE_STATUS, SKILL_STATUS } from '@proofwork/shared/constants';
import { countAvailability } from '@proofwork/shared/evidence';

/**
 * What evidence may read from challenges: titles, tags and whether a version was
 * validated. Nothing here loads statements, tests or reference solutions.
 */

/**
 * How many challenges count for each skill right now: published, with a current
 * version that passed validation, so it can actually be graded. Archived challenges
 * don't count (their passes still do).
 *
 * @returns {Promise<Map<string, number>>} by skill id
 */
export async function loadAvailability() {
  const published = await Challenge.find(
    { status: CHALLENGE_STATUS.PUBLISHED },
    { currentVersionId: 1 },
  ).lean();
  const versions = await ChallengeVersion.find(
    { _id: { $in: published.map((c) => c.currentVersionId) }, validatedAt: { $ne: null } },
    { skillIds: 1, languages: 1 },
  ).lean();
  const skills = await Skill.find(
    {},
    { kind: 1, languageKey: 1, status: 1, availabilityAtRetirement: 1 },
  ).lean();
  return countAvailability({ versions, skills });
}

/**
 * The skills that would drop below `minimum` available challenges if this one stopped
 * counting. Only skills that have enough now.
 *
 * @returns {Promise<string[] | null>} skill names; null if there is no such challenge
 */
export async function skillsDroppingBelow(challengeId, minimum) {
  const challenge = await Challenge.findById(challengeId, {
    status: 1,
    currentVersionId: 1,
  }).lean();
  if (!challenge) return null;
  if (challenge.status !== CHALLENGE_STATUS.PUBLISHED) return [];
  const version = await ChallengeVersion.findOne(
    { _id: challenge.currentVersionId, validatedAt: { $ne: null } },
    { skillIds: 1, languages: 1 },
  ).lean();
  if (!version) return [];
  const availability = await loadAvailability();
  const skills = await Skill.find(
    { status: SKILL_STATUS.ACTIVE },
    { name: 1, kind: 1, languageKey: 1 },
  ).lean();
  const mine = countAvailability({ versions: [version], skills });
  return skills
    .filter((skill) => {
      const id = String(skill._id);
      const now = availability.get(id) ?? 0;
      return mine.get(id) > 0 && now >= minimum && now - 1 < minimum;
    })
    .map((skill) => skill.name)
    .sort();
}

/**
 * Names for the versions evidence points at.
 *
 * @returns {Promise<Map<string, { title: string, slug: string, status: string }>>}
 *   by version id
 */
export async function challengeLabels(versionIds) {
  const versions = await ChallengeVersion.find(
    { _id: { $in: versionIds } },
    { challengeId: 1, title: 1 },
  ).lean();
  const challenges = await Challenge.find(
    { _id: { $in: versions.map((v) => v.challengeId) } },
    { slug: 1, status: 1 },
  ).lean();
  const byId = new Map(challenges.map((c) => [String(c._id), c]));
  return new Map(
    versions.map((version) => {
      const challenge = byId.get(String(version.challengeId));
      return [
        String(version._id),
        { title: version.title, slug: challenge.slug, status: challenge.status },
      ];
    }),
  );
}
