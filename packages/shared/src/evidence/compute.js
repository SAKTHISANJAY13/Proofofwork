/**
 * From stored results to per-skill facts (docs/evidence-rules.md). Pure: no clock, no
 * database, and the order of the input never matters.
 */
import {
  DIFFICULTY,
  EVIDENCE_LEVEL,
  SKILL_KIND,
  SUBMISSION_STATE,
  VERDICT,
} from '../constants/index.js';

const key = String;
const time = (date) => new Date(date).getTime();
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Oldest first; the submission id settles equal times. */
const bySubmitted = (a, b) =>
  time(a.submittedAt) - time(b.submittedAt) ||
  compareText(key(a.submissionId), key(b.submissionId));

/**
 * The results that may count at all. A submission counts only through the evaluation
 * it was settled with, which must agree with it, on a validated version.
 *
 * @param {object} input
 * @param {object[]} input.submissions the student's submissions (any state)
 * @param {object[]} input.evaluations the evaluations they point at
 * @param {Iterable<unknown>} input.validatedVersionIds
 */
export function eligibleAssessments({ submissions, evaluations, validatedVersionIds }) {
  const byId = new Map(evaluations.map((e) => [key(e._id), e]));
  const validated = new Set([...validatedVersionIds].map(key));
  const assessments = [];

  for (const submission of submissions) {
    if (submission.state !== SUBMISSION_STATE.COMPLETED) continue;
    const evaluation = byId.get(key(submission.evaluationId));
    const snapshot = submission.challengeSnapshot;
    const agrees =
      evaluation &&
      key(evaluation.submissionId) === key(submission._id) &&
      key(evaluation.studentId) === key(submission.studentId) &&
      key(evaluation.challengeId) === key(submission.challengeId) &&
      key(evaluation.challengeVersionId) === key(snapshot.challengeVersionId) &&
      Object.hasOwn(VERDICT, evaluation.verdict);
    if (!agrees || !validated.has(key(snapshot.challengeVersionId))) continue;

    assessments.push({
      submissionId: submission._id,
      evaluationId: evaluation._id,
      challengeId: submission.challengeId,
      challengeVersionId: snapshot.challengeVersionId,
      versionNumber: snapshot.versionNumber,
      difficulty: snapshot.difficulty,
      skillIds: snapshot.skillIds,
      language: submission.language,
      verdict: evaluation.verdict,
      score: evaluation.score,
      submittedAt: submission.createdAt,
      completedAt: evaluation.finishedAt,
    });
  }
  return assessments;
}

/** One challenge's part: the first pass, or else the best and then latest try. */
function contribution(attempts) {
  const ordered = [...attempts].sort(bySubmitted);
  const firstPass = ordered.find((a) => a.verdict === VERDICT.ACCEPTED);
  const best =
    firstPass ?? ordered.reduce((found, next) => (next.score >= found.score ? next : found));
  return {
    challengeId: best.challengeId,
    challengeVersionId: best.challengeVersionId,
    versionNumber: best.versionNumber,
    difficulty: best.difficulty,
    passed: Boolean(firstPass),
    verdict: best.verdict,
    attempts: ordered.length,
    submissionId: best.submissionId,
    evaluationId: best.evaluationId,
    submittedAt: best.submittedAt,
    completedAt: best.completedAt,
    firstPassedAt: firstPass ? firstPass.submittedAt : null,
    lastAttemptAt: ordered.at(-1).submittedAt,
  };
}

const isMediumOrHard = (c) => c.difficulty !== DIFFICULTY.EASY;

/** When the passes, in the order they happened, first met both count thresholds. */
function countsMetAt(passes, { minUniquePassed, minPassedMediumOrHard }) {
  const ordered = [...passes].sort(
    (a, b) =>
      time(a.firstPassedAt) - time(b.firstPassedAt) ||
      compareText(key(a.challengeId), key(b.challengeId)),
  );
  let harder = 0;
  for (const [index, pass] of ordered.entries()) {
    if (isMediumOrHard(pass)) harder += 1;
    if (index + 1 >= minUniquePassed && harder >= minPassedMediumOrHard) return pass.firstPassedAt;
  }
  return null;
}

/** Facts for one skill from its contributions (one per challenge). */
function summarize(skillId, contributions, rules) {
  const passes = contributions.filter((c) => c.passed);
  const byDifficulty = Object.fromEntries(
    Object.values(DIFFICULTY).map((difficulty) => {
      const at = contributions.filter((c) => c.difficulty === difficulty);
      return [difficulty, { assessed: at.length, passed: at.filter((c) => c.passed).length }];
    }),
  );
  const met = countsMetAt(passes, rules.demonstrated);
  let level = EVIDENCE_LEVEL.ASSESSED;
  if (passes.length > 0) level = EVIDENCE_LEVEL.PASSED;
  if (met) level = EVIDENCE_LEVEL.COUNTS_MET;

  return {
    skillId,
    rulesVersion: rules.version,
    uniqueAssessed: contributions.length,
    uniquePassed: passes.length,
    passedMediumOrHard: passes.filter(isMediumOrHard).length,
    byDifficulty,
    level,
    lastAssessedAt: new Date(Math.max(...contributions.map((c) => time(c.lastAttemptAt)))),
    countsMetAt: met,
    contributions: contributions.map(({ lastAttemptAt: _unused, ...stored }) => stored),
  };
}

/**
 * The skills a piece of work is evidence for: the tags of the version it was sent
 * for, and its language's skill (E3). Claim-only skills are never assessed, and a
 * retired skill takes nothing submitted after it was retired.
 */
function effectiveSkills(assessment, skillsById, languageSkills) {
  const ids = new Set(assessment.skillIds.map(key));
  const language = languageSkills.get(assessment.language);
  if (language) ids.add(language);
  return [...ids].filter((id) => {
    const skill = skillsById.get(id);
    if (!skill || skill.kind === SKILL_KIND.CLAIM_ONLY) return false;
    return !skill.retiredAt || time(assessment.submittedAt) < time(skill.retiredAt);
  });
}

/**
 * @param {object} input
 * @param {ReturnType<typeof eligibleAssessments>} input.assessments
 * @param {{ _id: unknown, kind: string, languageKey?: string, retiredAt?: Date }[]}
 *   input.skills
 * @param {typeof import('./rules/v1.js').RULES_V1} input.rules
 * @returns {object[]} one entry per skill with at least one assessment, by skill id.
 *   Challenges are counted once each, whatever the number of attempts or versions
 */
export function computeSkillEvidence({ assessments, skills, rules }) {
  const skillsById = new Map(skills.map((s) => [key(s._id), s]));
  const languageSkills = new Map(
    skills.filter((s) => s.languageKey).map((s) => [s.languageKey, key(s._id)]),
  );

  /** skill id → challenge id → attempts */
  const grouped = new Map();
  for (const assessment of assessments) {
    for (const skillId of effectiveSkills(assessment, skillsById, languageSkills)) {
      if (!grouped.has(skillId)) grouped.set(skillId, new Map());
      const challenges = grouped.get(skillId);
      const challengeId = key(assessment.challengeId);
      if (!challenges.has(challengeId)) challenges.set(challengeId, []);
      challenges.get(challengeId).push(assessment);
    }
  }

  return [...grouped.keys()].sort(compareText).map((skillId) => {
    const challenges = grouped.get(skillId);
    const contributions = [...challenges.keys()]
      .sort(compareText)
      .map((challengeId) => contribution(challenges.get(challengeId)));
    return summarize(skillsById.get(skillId)._id, contributions, rules);
  });
}
