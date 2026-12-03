/** Plain statements of where a skill stands, built only from what the server sent. */

const challenges = (n) => `${n} ${n === 1 ? 'challenge' : 'challenges'}`;

export function requirementLabel({ key, required }) {
  if (key === 'UNIQUE_PASSED') return `Pass at least ${required} different challenges`;
  if (key === 'PASSED_MEDIUM_OR_HARD') return `Pass at least ${required} Medium or Hard challenge`;
  return `At least ${required} challenges available for this skill`;
}

function unmet({ key, required, actual }) {
  if (key === 'UNIQUE_PASSED') {
    return `Demonstrated needs ${required} different challenges (${actual} so far).`;
  }
  if (key === 'PASSED_MEDIUM_OR_HARD') return 'At least one pass must be Medium or Hard.';
  return `This skill doesn't have ${required} available challenges yet, so it can't be Demonstrated.`;
}

/** @returns {string | null} null for a skill that can't be assessed */
export function standingSentence({ skill, status, evidence, requirements }) {
  if (!skill.assessable) return null;
  if (!evidence) {
    return 'You have claimed this skill but have not completed an eligible assessment yet.';
  }
  if (evidence.passed === 0) {
    return `You have attempted ${challenges(evidence.assessed)} and passed none yet.`;
  }
  const passed = `You have passed ${evidence.passed} unique ${evidence.passed === 1 ? 'challenge' : 'challenges'}.`;
  if (status === 'DEMONSTRATED') return passed;
  return [passed, ...requirements.filter((r) => !r.met).map(unmet)].join(' ');
}
