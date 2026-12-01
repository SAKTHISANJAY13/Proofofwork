import { SUBMISSION_STATE, VERSION_STATE } from '@proofwork/shared/constants';
import { ChallengeVersion, Submission } from '@proofwork/shared/models';

/**
 * May this submission be claimed? A queued one waits, without using a claim, until
 * its version's reference solution has passed (P8-6). Anything else is left to the
 * claim to refuse.
 *
 * @returns {Promise<boolean>}
 */
export async function isGradable(submissionId) {
  const waiting = await Submission.findOne(
    { _id: submissionId, state: SUBMISSION_STATE.QUEUED },
    { 'challengeSnapshot.challengeVersionId': 1 },
  ).lean();
  if (!waiting) return true;
  const validated = await ChallengeVersion.exists({
    _id: waiting.challengeSnapshot.challengeVersionId,
    state: VERSION_STATE.PUBLISHED,
    validatedAt: { $ne: null },
  });
  return validated !== null;
}
