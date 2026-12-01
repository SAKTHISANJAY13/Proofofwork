/** What each audit entry about a challenge is called. */
const ACTIONS = Object.freeze({
  CHALLENGE_CREATED: 'Created',
  CHALLENGE_VERSION_CREATED: 'Started a new version',
  CHALLENGE_DRAFT_DISCARDED: 'Discarded the draft',
  CHALLENGE_TESTS_CHANGED: 'Changed the test cases',
  CHALLENGE_PUBLISHED: 'Published',
  CHALLENGE_ARCHIVED: 'Archived',
  CHALLENGE_DELETED: 'Deleted',
  CHALLENGE_VALIDATION_REQUESTED: 'Asked for the solution to be checked',
});
const TEST_CHANGES = Object.freeze({
  added: 'Added a test case',
  replaced: 'Changed a test case',
  removed: 'Removed a test case',
  reordered: 'Reordered the test cases',
});

export const historyLabel = ({ action, change }) =>
  TEST_CHANGES[change] ?? ACTIONS[action] ?? action;

export const HISTORY_ACTIONS = Object.keys(ACTIONS);

/** Why a check of a reference solution failed. */
export const VALIDATION_REASONS = Object.freeze({
  NO_REFERENCE_SOLUTION: 'there is no reference solution.',
  COMPILATION_FAILED: 'the reference solution didn’t compile with GNU g++.',
  TESTS_FAILED: 'the reference solution didn’t pass every test within the limits.',
});

export const VISIBILITY_LABELS = Object.freeze({ PUBLIC: 'Public example', HIDDEN: 'Hidden' });

/** "Draft v1" · "v2 published, v3 in draft" · "v2 archived" */
export function versionSummary({ status, currentVersion, draftVersion }) {
  if (status === 'DRAFT') return `v${draftVersion} not published`;
  if (status === 'ARCHIVED') return `v${currentVersion} archived`;
  return draftVersion
    ? `v${currentVersion} published, v${draftVersion} in draft`
    : `v${currentVersion} published`;
}
