/**
 * What a student receives about their own submissions. Allow-lists: no internal
 * challenge, version or skill ids, and nothing about claims, leases or delivery.
 */
import { SUBMISSION_STATE } from '@proofwork/shared/constants';

const retryable = (submission, retryId) =>
  submission.state === SUBMISSION_STATE.INTERNAL_ERROR && !retryId;

/** The part that changes while a submission is being processed. */
export function toSubmissionStatus(submission, { retryId }) {
  return {
    id: String(submission._id),
    state: submission.state,
    // Null until evaluation exists (Phase 8).
    verdict: submission.verdict,
    attempt: submission.attempt,
    retryId: retryId ? String(retryId) : null,
    canRetry: retryable(submission, retryId),
    stateChangedAt: submission.stateChangedAt,
  };
}

/** One row of the history. Never the source code. */
export function toSubmissionSummary(submission, { challenge, retryId }) {
  return {
    ...toSubmissionStatus(submission, { retryId }),
    challenge: {
      slug: submission.challengeSlug,
      title: challenge.title,
      status: challenge.status,
    },
    version: submission.challengeSnapshot.versionNumber,
    language: submission.language,
    retryOf: submission.retryOf ? String(submission.retryOf) : null,
    createdAt: submission.createdAt,
  };
}

/** The owner's own submission, source included. */
export function toSubmissionDetail(submission, context) {
  return {
    ...toSubmissionSummary(submission, context),
    sourceCode: submission.sourceCode,
    sourceBytes: submission.sourceBytes,
  };
}
