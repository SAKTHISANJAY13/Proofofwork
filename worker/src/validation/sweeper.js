import { VERSION_STATE } from '@proofwork/shared/constants';
import { ChallengeValidation, ChallengeVersion } from '@proofwork/shared/models';

/** Enough for one sweep; the rest follow on the next. */
const BATCH = 50;

/**
 * Queue every published version that this sandbox image hasn't checked yet: newly
 * published ones, all of them after the image changes, and any whose check was lost
 * to a platform failure. A version that failed on this image isn't tried again by
 * itself; an administrator can ask.
 *
 * @param {object} deps
 * @param {string} deps.imageId
 * @param {(challengeVersionId: string) => Promise<unknown>} deps.deliver
 */
export function createValidationSweeper({ imageId, deliver, logger, batch = BATCH }) {
  return async function sweep() {
    const checked = await ChallengeValidation.find({ imageId }).distinct('challengeVersionId');
    const waiting = await ChallengeVersion.find(
      { state: VERSION_STATE.PUBLISHED, _id: { $nin: checked } },
      { _id: 1 },
    )
      // Versions students are waiting on come first: those never validated.
      .sort({ validatedAt: 1, publishedAt: 1 })
      .limit(batch)
      .lean();
    for (const version of waiting) await deliver(String(version._id));
    if (waiting.length > 0) {
      logger.debug({ queued: waiting.length }, 'Versions queued for checking');
    }
    return waiting.length;
  };
}
