/**
 * From facts to what is shown (docs/evidence-rules.md §4). Pure. A status is derived
 * on every read from the stored facts, the claim and how many challenges are
 * available now, so none of those need a recalculation.
 */
import { EVIDENCE_STATUS, SKILL_KIND, SKILL_STATUS } from '../constants/index.js';

export const REQUIREMENT = Object.freeze({
  UNIQUE_PASSED: 'UNIQUE_PASSED',
  PASSED_MEDIUM_OR_HARD: 'PASSED_MEDIUM_OR_HARD',
  AVAILABLE_CHALLENGES: 'AVAILABLE_CHALLENGES',
});

const requirement = (name, required, actual) => ({
  key: name,
  required,
  actual,
  met: actual >= required,
});

/** The three conditions for DEMONSTRATED, with where the student stands. */
export function requirementsFor({ facts, available, rules }) {
  const { minUniquePassed, minPassedMediumOrHard, minAvailable } = rules.demonstrated;
  return [
    requirement(REQUIREMENT.UNIQUE_PASSED, minUniquePassed, facts?.uniquePassed ?? 0),
    requirement(
      REQUIREMENT.PASSED_MEDIUM_OR_HARD,
      minPassedMediumOrHard,
      facts?.passedMediumOrHard ?? 0,
    ),
    requirement(REQUIREMENT.AVAILABLE_CHALLENGES, minAvailable, available),
  ];
}

/**
 * @param {object} input
 * @param {boolean} input.claimed
 * @param {object | null} input.facts the stored evidence for this skill, if any
 * @param {number} input.available challenges that count for the skill
 * @param {object} input.rules
 * @returns {string | null} null: nothing to show (not claimed, never assessed)
 */
export function deriveStatus({ claimed, facts, available, rules }) {
  if (!facts || facts.uniqueAssessed === 0) return claimed ? EVIDENCE_STATUS.CLAIMED : null;
  if (facts.uniquePassed === 0) return EVIDENCE_STATUS.ASSESSED;
  return requirementsFor({ facts, available, rules }).every((r) => r.met)
    ? EVIDENCE_STATUS.DEMONSTRATED
    : EVIDENCE_STATUS.PARTIALLY_DEMONSTRATED;
}

export function isStale(lastAssessedAt, now, rules) {
  if (!lastAssessedAt) return false;
  const age = now.getTime() - new Date(lastAssessedAt).getTime();
  return age > rules.staleAfterDays * 24 * 60 * 60 * 1000;
}

/**
 * How many challenges count for each skill.
 *
 * @param {object} input
 * @param {{ skillIds: unknown[], languages: string[] }[]} input.versions the current,
 *   validated version of every published challenge
 * @param {object[]} input.skills
 * @returns {Map<string, number>} by skill id; a retired skill keeps what it had
 */
export function countAvailability({ versions, skills }) {
  return new Map(
    skills.map((skill) => {
      const id = String(skill._id);
      const retired = skill.status === SKILL_STATUS.INACTIVE;
      if (retired && Number.isInteger(skill.availabilityAtRetirement)) {
        return [id, skill.availabilityAtRetirement];
      }
      if (skill.kind === SKILL_KIND.CLAIM_ONLY) return [id, 0];
      const counts = versions.filter((version) =>
        skill.kind === SKILL_KIND.LANGUAGE
          ? version.languages.includes(skill.languageKey)
          : version.skillIds.some((tag) => String(tag) === id),
      );
      return [id, counts.length];
    }),
  );
}
