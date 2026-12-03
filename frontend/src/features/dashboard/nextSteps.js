/**
 * What to do next: fixed rules in a fixed order over what the server sent. No ranking
 * and no thresholds. A rule whose data hasn't loaded is skipped, never guessed.
 */
import { completionLink } from './completionLinks.js';

export const MAX_STEPS = 3;

/**
 * True only when the numbers prove a challenge is left to try: more are available
 * than have ever been assessed.
 */
function hasUntried({ skill, status, evidence, available }) {
  return (
    skill.assessable &&
    skill.active &&
    status !== 'DEMONSTRATED' &&
    available > (evidence?.assessed ?? 0)
  );
}

function submissionSteps(items) {
  if (items.length === 0) {
    return [{ key: 'first', text: 'Solve your first challenge', to: '/challenges' }];
  }
  const steps = [];
  const [latest] = items;
  if (latest.state === 'INTERNAL_ERROR' && latest.canRetry) {
    steps.push({
      key: 'retry',
      text: 'Retry the submission we couldn’t process. It doesn’t count against you.',
      to: `/submissions/${latest.id}`,
    });
  }
  const graded = items.find((s) => s.state === 'COMPLETED' && s.verdict);
  if (graded && graded.verdict !== 'ACCEPTED') {
    steps.push({
      key: 'review',
      text: `Review your latest result for ${graded.challenge.title ?? graded.challenge.slug}`,
      to: `/submissions/${graded.id}`,
    });
  }
  return steps;
}

/** A skill to practise. Held back while the evidence is being recalculated. */
function skillSteps(evidence) {
  if (evidence.calculation.pending) return [];
  const entry = evidence.skills.find(hasUntried);
  if (!entry) return [];
  const { skill } = entry;
  // Challenges are tagged by topic, not by language, so a language has no filter.
  const to =
    skill.kind === 'LANGUAGE'
      ? '/challenges'
      : `/challenges?skill=${encodeURIComponent(skill.slug)}`;
  return [{ key: 'skill', text: `Try a challenge for ${skill.name}`, to }];
}

/**
 * @param {object} data each part is undefined until its request has answered
 * @param {object} [data.profile]
 * @param {object} [data.evidence]
 * @param {object[]} [data.submissions] newest first
 * @returns {{ key: string, text: string, to: string }[]}
 */
export function nextSteps({ profile, evidence, submissions }) {
  const steps = [];
  if (profile && !profile.emailVerified) {
    steps.push({
      key: 'verify',
      text: 'Verify your email so you can submit code',
      to: '/settings/security',
    });
  }
  if (submissions) steps.push(...submissionSteps(submissions));
  const todo = profile?.completion.items.find((item) => !item.done);
  if (todo) steps.push({ key: 'profile', text: todo.label, to: completionLink(todo.key) });
  if (evidence) steps.push(...skillSteps(evidence));
  return steps.slice(0, MAX_STEPS);
}
