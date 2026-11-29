import { CHALLENGE_STATUS } from '@proofwork/shared/constants';
import { toSkillView } from '../skills/skills.serializers.js';

/**
 * Response shapes (allow-lists). Everything here is for ADMINS: it includes hidden
 * test previews and reference solutions. Student shapes are built separately.
 */

const skillViews = (skillIds, skillsById) =>
  skillIds
    .map((id) => skillsById.get(String(id)))
    .filter(Boolean)
    .map(toSkillView);

/** Version numbers are contiguous, so the published one follows from the highest. */
function versionNumbers(challenge) {
  const draft = challenge.draftVersionId ? challenge.latestVersionNumber : null;
  if (challenge.status === CHALLENGE_STATUS.DRAFT) return { currentVersion: null, draft };
  return { currentVersion: challenge.latestVersionNumber - (draft ? 1 : 0), draft };
}

export function toAdminChallengeSummary(challenge, skillsById) {
  const { currentVersion, draft } = versionNumbers(challenge);
  return {
    id: String(challenge._id),
    slug: challenge.slug,
    status: challenge.status,
    title: challenge.listing.title,
    difficulty: challenge.listing.difficulty,
    skills: skillViews(challenge.listing.skillIds, skillsById),
    currentVersion,
    draftVersion: draft,
    publishedAt: challenge.publishedAt,
    createdAt: challenge.createdAt,
    updatedAt: challenge.updatedAt,
  };
}

/** A test in a version's list: sizes and the start of the data, not all of it. */
function toTestSummary(ref, index, preview) {
  return {
    id: String(ref.testCaseId),
    order: index + 1,
    visibility: ref.visibility,
    inputBytes: ref.inputBytes,
    outputBytes: ref.outputBytes,
    inputPreview: preview?.inputPreview ?? '',
    outputPreview: preview?.outputPreview ?? '',
    explanation: preview?.explanation ?? null,
  };
}

export function toAdminVersion(version, { skillsById, previews }) {
  return {
    number: version.number,
    state: version.state,
    title: version.title,
    statement: version.statement,
    inputFormat: version.inputFormat,
    outputFormat: version.outputFormat,
    constraints: version.constraints,
    difficulty: version.difficulty,
    skills: skillViews(version.skillIds, skillsById),
    limits: {
      timeLimitMs: version.limits.timeLimitMs,
      memoryLimitMb: version.limits.memoryLimitMb,
    },
    languages: [...version.languages],
    referenceSolution: version.referenceSolution
      ? {
          language: version.referenceSolution.language,
          sourceCode: version.referenceSolution.sourceCode,
        }
      : null,
    tests: version.tests.map((ref, i) =>
      toTestSummary(ref, i, previews.get(String(ref.testCaseId))),
    ),
    changeNote: version.changeNote,
    publishedAt: version.publishedAt,
    validatedAt: version.validatedAt,
  };
}

export function toAdminTestCase(testCase) {
  return {
    id: String(testCase._id),
    visibility: testCase.visibility,
    input: testCase.input,
    expectedOutput: testCase.expectedOutput,
    explanation: testCase.explanation ?? null,
  };
}

export function toAdminChallengeDetail({
  challenge,
  skillsById,
  draft,
  current,
  versions,
  publishIssues,
  history,
}) {
  return {
    ...toAdminChallengeSummary(challenge, skillsById),
    revision: challenge.revision,
    archivedAt: challenge.archivedAt,
    draft,
    current,
    versions: versions.map((v) => ({
      number: v.number,
      state: v.state,
      publishedAt: v.publishedAt,
      validatedAt: v.validatedAt,
      changeNote: v.changeNote,
    })),
    publishIssues,
    history: history.map((entry) => ({
      action: entry.action,
      at: entry.at,
      version: entry.details?.version ?? null,
      change: entry.details?.change ?? null,
    })),
  };
}
