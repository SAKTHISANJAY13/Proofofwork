import { ChallengeVersion } from '@proofwork/shared/models';
import { AUDIT_ACTIONS, VERSION_STATE } from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import { challengeNotFound, conflict, recordChallengeAudit } from './challengeStore.js';

/**
 * An administrator asking for a published version's reference solution to be checked
 * (P8-6). Nothing is compiled or run here, and nothing about the challenge changes:
 * the worker does the check and records it.
 */
export function createChallengeValidationRequests({
  logger,
  clock = systemClock,
  validationQueue,
}) {
  return {
    async request(actor, challengeId, number) {
      const version = await ChallengeVersion.findOne({ challengeId, number })
        .select('state')
        .lean();
      if (!version) throw challengeNotFound();
      if (version.state !== VERSION_STATE.PUBLISHED) {
        throw conflict('Only a published version can be checked.');
      }
      try {
        await validationQueue.request(String(version._id));
      } catch (err) {
        logger.warn({ err: err.message }, 'Could not queue a version to be checked');
        throw new AppError(
          'SERVICE_UNAVAILABLE',
          503,
          'The check couldn’t be requested right now. Please try again shortly.',
        );
      }
      await recordChallengeAudit(undefined, {
        action: AUDIT_ACTIONS.CHALLENGE_VALIDATION_REQUESTED,
        challengeId,
        actor,
        details: { version: number },
        at: clock.now(),
      });
    },
  };
}
