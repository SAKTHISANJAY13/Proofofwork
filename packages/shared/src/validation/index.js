/**
 * Recording a check of a published version (P8-6). Written by the worker, read by the
 * API. This is the only change anything makes to a published version: setting
 * `validatedAt`, once (the model refuses everything else).
 */
import mongoose from 'mongoose';
import { SUBMISSION_STATE, VALIDATION_STATUS, VERSION_STATE } from '../constants/index.js';
import { ChallengeValidation } from '../models/ChallengeValidation.js';
import { ChallengeVersion } from '../models/ChallengeVersion.js';
import { Submission } from '../models/Submission.js';

/**
 * Store a result. A version that passes for the first time becomes validated, and
 * the submissions waiting for it become due for delivery at once; all in one
 * transaction. A later failure changes nothing about the version.
 *
 * @param {object} result the ChallengeValidation fields
 * @param {object} options
 * @param {Date} options.now
 * @returns {Promise<{ validated: boolean }>} whether this call validated the version
 */
export async function recordValidation(result, { now }) {
  const session = await mongoose.startSession();
  try {
    let validated = false;
    // The driver may run this again after a conflict; it keeps nothing between runs.
    await session.withTransaction(async () => {
      validated = false;
      await ChallengeValidation.create([{ ...result, finishedAt: now }], { session });
      if (result.status !== VALIDATION_STATUS.PASSED) return;
      const { modifiedCount } = await ChallengeVersion.updateOne(
        { _id: result.challengeVersionId, state: VERSION_STATE.PUBLISHED, validatedAt: null },
        { $set: { validatedAt: now } },
        // Nothing about a published version changes but this field.
        { session, timestamps: false },
      );
      validated = modifiedCount === 1;
      if (!validated) return;
      await Submission.updateMany(
        {
          state: SUBMISSION_STATE.QUEUED,
          'challengeSnapshot.challengeVersionId': result.challengeVersionId,
        },
        { $set: { 'dispatch.nextAttemptAt': now, 'dispatch.deliveries': 0 } },
        { session },
      );
    });
    return { validated };
  } finally {
    await session.endSession();
  }
}
