import {
  CHALLENGE_LIMITS as LIMITS,
  SKILL_KIND,
  SKILL_STATUS,
  TEST_VISIBILITY,
  UMBRELLA_SKILL_SLUG,
} from '@proofwork/shared/constants';

const SECTIONS = [
  ['statement', 'Write the problem statement.'],
  ['inputFormat', 'Describe the input format.'],
  ['outputFormat', 'Describe the output format.'],
  ['constraints', 'List the constraints.'],
];

const within = (value, min, max) => value >= min && value <= max;

/**
 * What still stops a draft from being published (P6-1: structure only; whether a
 * reference solution passes the tests is checked afterwards, by the worker).
 *
 * @param {object} version the draft
 * @param {object[]} skills the skill documents its skillIds point at
 * @returns {{ path: string, message: string }[]} empty when it can be published
 */
export function publishIssues(version, skills) {
  const issues = [];
  const add = (path, message) => issues.push({ path, message });

  for (const [field, message] of SECTIONS) if (!version[field]) add(field, message);

  if (!skills.some((s) => s.kind === SKILL_KIND.TOPIC))
    add('topicIds', 'Choose at least one topic.');
  if (
    skills.length !== version.skillIds.length ||
    skills.some((s) => s.status !== SKILL_STATUS.ACTIVE)
  ) {
    add('topicIds', 'Remove retired skills.');
  }
  if (!skills.some((s) => s.slug === UMBRELLA_SKILL_SLUG)) {
    add('topicIds', 'The Data Structures & Algorithms skill is missing: load the skill list.');
  }

  for (const visibility of Object.values(TEST_VISIBILITY)) {
    if (!version.tests.some((t) => t.visibility === visibility)) {
      add('tests', `Add at least one ${visibility.toLowerCase()} test case.`);
    }
  }

  const { timeLimitMs, memoryLimitMb } = version.limits;
  if (!within(timeLimitMs, LIMITS.TIME_MS_MIN, LIMITS.TIME_MS_MAX)) {
    add('limits', 'The time limit is out of range.');
  }
  if (!within(memoryLimitMb, LIMITS.MEMORY_MB_MIN, LIMITS.MEMORY_MB_MAX)) {
    add('limits', 'The memory limit is out of range.');
  }
  if (!version.languages.length) add('languages', 'Choose at least one language.');

  return issues;
}
