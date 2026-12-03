/** Evidence as its owner sees it. Built field by field (allow-list). */
import { EVIDENCE_STATUS, SKILL_KIND } from '@proofwork/shared/constants';
import { isStale, requirementsFor } from '@proofwork/shared/evidence';
import { toSkillView } from '../skills/skills.serializers.js';

export const OWN_DISCLAIMER =
  'Evidence comes from automatic grading of coding challenges. The work is not proctored, ' +
  'so ProofWork does not verify who wrote the code.';

const toFacts = (row, rules, now) =>
  row
    ? {
        assessed: row.uniqueAssessed,
        passed: row.uniquePassed,
        passedMediumOrHard: row.passedMediumOrHard,
        byDifficulty: Object.fromEntries(
          ['EASY', 'MEDIUM', 'HARD'].map((d) => [
            d,
            { assessed: row.byDifficulty[d].assessed, passed: row.byDifficulty[d].passed },
          ]),
        ),
        lastAssessedAt: row.lastAssessedAt,
        stale: isStale(row.lastAssessedAt, now, rules),
      }
    : null;

export function toEvidenceSkill({ skill, claimed, standing, now }) {
  const { row, rules, available, status } = standing;
  return {
    skill: toSkillView(skill),
    claimed,
    status,
    evidence: toFacts(row, rules, now),
    available,
    requirements:
      skill.kind === SKILL_KIND.CLAIM_ONLY ? [] : requirementsFor({ facts: row, available, rules }),
    rulesVersion: rules.version,
  };
}

/**
 * Counts for the student's overview, from the entries and rows already loaded.
 * `assessed` is every skill with graded work, whatever its status, so it includes
 * the partial and demonstrated ones. A challenge that counts for several skills is
 * one passed challenge.
 *
 * @param {object[]} entries the `toEvidenceSkill` views being returned
 * @param {Iterable<{ contributions: object[] }>} rows the student's evidence rows
 */
export function toTotals(entries, rows) {
  const passed = new Set();
  for (const row of rows) {
    for (const c of row.contributions) if (c.passed) passed.add(String(c.challengeId));
  }
  const count = (matches) => entries.filter(matches).length;
  return {
    claimed: count((e) => e.claimed),
    assessed: count((e) => e.evidence?.assessed > 0),
    demonstrated: count((e) => e.status === EVIDENCE_STATUS.DEMONSTRATED),
    passedChallenges: passed.size,
  };
}

/** Whether a recalculation is outstanding. Failures are never described. */
export function toCalculation(state) {
  const pending = Boolean(state && state.revision > state.appliedRevision);
  return {
    pending,
    delayed: pending && state.failures > 0,
    calculatedAt: state?.calculatedAt ?? null,
  };
}

/** One challenge's part in a skill, for the student who sent it. */
export function toOwnContribution(contribution, label) {
  return {
    challenge: { title: label.title, slug: label.slug, open: label.status === 'PUBLISHED' },
    difficulty: contribution.difficulty,
    versionNumber: contribution.versionNumber,
    passed: contribution.passed,
    verdict: contribution.verdict,
    attempts: contribution.attempts,
    submissionId: String(contribution.submissionId),
    submittedAt: contribution.submittedAt,
    completedAt: contribution.completedAt,
    firstPassedAt: contribution.firstPassedAt,
  };
}
