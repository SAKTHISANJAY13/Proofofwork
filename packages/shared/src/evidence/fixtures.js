/** Plain objects shaped like the stored records, for the engine's tests. */
const DAY = 24 * 60 * 60 * 1000;
export const at = (day) => new Date(Date.parse('2026-01-01T00:00:00Z') + day * DAY);

export const SKILLS = [
  { _id: 'cpp', kind: 'LANGUAGE', languageKey: 'cpp17', status: 'ACTIVE' },
  { _id: 'dsa', kind: 'UMBRELLA', status: 'ACTIVE' },
  { _id: 'sorting', kind: 'TOPIC', status: 'ACTIVE' },
  { _id: 'strings', kind: 'TOPIC', status: 'ACTIVE' },
  { _id: 'react', kind: 'CLAIM_ONLY', status: 'ACTIVE' },
];

let sequence = 0;

/**
 * A completed submission with its evaluation.
 * @returns {{ submission: object, evaluation: object }}
 */
export function work({
  challenge = 'c1',
  version = 1,
  difficulty = 'EASY',
  skillIds = ['sorting', 'dsa'],
  verdict = 'ACCEPTED',
  score = verdict === 'ACCEPTED' ? 100 : 0,
  day = 0,
  id,
  student = 'student',
} = {}) {
  sequence += 1;
  const n = id ?? String(sequence).padStart(4, '0');
  const challengeVersionId = `${challenge}-v${version}`;
  return {
    submission: {
      _id: `s${n}`,
      studentId: student,
      challengeId: challenge,
      challengeSnapshot: { challengeVersionId, versionNumber: version, difficulty, skillIds },
      language: 'cpp17',
      state: 'COMPLETED',
      evaluationId: `e${n}`,
      createdAt: at(day),
    },
    evaluation: {
      _id: `e${n}`,
      submissionId: `s${n}`,
      studentId: student,
      challengeId: challenge,
      challengeVersionId,
      verdict,
      score,
      finishedAt: at(day),
    },
  };
}

/** The input of `eligibleAssessments`, with every version validated. */
export const inputOf = (items) => ({
  submissions: items.map((i) => i.submission),
  evaluations: items.map((i) => i.evaluation),
  validatedVersionIds: items.map((i) => i.submission.challengeSnapshot.challengeVersionId),
});
