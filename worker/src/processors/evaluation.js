import { SUBMISSION_TIMING } from '@proofwork/shared/constants';
import { evaluationJobSchema } from '@proofwork/shared/queues';
import { claimSubmission, releaseSubmission, renewLease } from '@proofwork/shared/submissions';

/** Why a handler is told to stop. */
export const STOP_REASONS = Object.freeze({
  LEASE_LOST: 'LEASE_LOST',
  SHUTDOWN: 'SHUTDOWN',
});

const whenAborted = (signal) =>
  new Promise((_, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });

/** Names and codes only: a message could quote what was being processed. */
const kindOf = (err) => ({ err: err?.name ?? String(err), code: err?.code });

/**
 * Coordination for one evaluation job: claim the submission, keep its lease alive
 * while a handler works, and give it back if the handler doesn't settle it.
 *
 * This code never reads, compiles or runs a submission. That would be the handler's
 * job, and **the product has none**: Phase 8 provides it. Only tests pass one.
 *
 * Handler contract: `evaluate({ submission, token, signal })`.
 *   - It records its own outcome, in a write conditional on `token`, so that a handler
 *     that lost its lease can't overwrite anything.
 *   - It must stop when `signal` aborts. The processor doesn't wait for it either way.
 *   - If it throws, or returns without having settled the submission, that is an
 *     infrastructure failure: the claim is used up and nothing is held against the
 *     student.
 */
export function createEvaluationProcessor({
  evaluate,
  workerId,
  clock,
  logger,
  leaseMs = SUBMISSION_TIMING.LEASE_MS,
  heartbeatMs = SUBMISSION_TIMING.HEARTBEAT_MS,
}) {
  if (typeof evaluate !== 'function') throw new TypeError('An evaluation handler is required');
  const inFlight = new Set();
  let stopping = false;

  /** Renew until told to stop; abort the work as soon as the lease isn't surely ours. */
  function keepLease(submissionId, token, controller) {
    let expiresAt = clock.now().getTime() + leaseMs;
    let renewing = false;
    const lose = () => controller.abort(new Error(STOP_REASONS.LEASE_LOST));
    const timer = setInterval(async () => {
      const now = clock.now();
      // Also covers a renewal that hangs or keeps failing.
      if (now.getTime() >= expiresAt) return lose();
      if (renewing) return;
      renewing = true;
      try {
        if (await renewLease(submissionId, { token, now, leaseMs })) {
          expiresAt = now.getTime() + leaseMs;
        } else {
          lose();
        }
      } catch (err) {
        logger.warn({ submissionId, ...kindOf(err) }, 'Could not renew a lease');
      } finally {
        renewing = false;
      }
    }, heartbeatMs);
    return () => clearInterval(timer);
  }

  /** @returns {Promise<'ignored' | 'settled' | 'QUEUED' | 'INTERNAL_ERROR'>} */
  async function process(job) {
    const parsed = evaluationJobSchema.safeParse(job.data);
    if (!parsed.success) {
      logger.error({ jobId: job.id }, 'Ignoring an invalid evaluation job');
      return 'ignored';
    }
    const { submissionId } = parsed.data;
    if (stopping) return 'ignored'; // still queued; the sweeper offers it again

    const taken = await claimSubmission(submissionId, { workerId, now: clock.now(), leaseMs });
    if (!taken) {
      // Deleted, already held, finished or out of claims: duplicate and late jobs.
      logger.debug({ submissionId }, 'Nothing to claim');
      return 'ignored';
    }
    const { submission, token } = taken;
    logger.info({ submissionId, claims: submission.claims }, 'Submission claimed');

    const controller = new AbortController();
    inFlight.add(controller);
    // A shutdown may have arrived while claiming.
    if (stopping) controller.abort(new Error(STOP_REASONS.SHUTDOWN));
    const stopRenewing = keepLease(submissionId, token, controller);
    try {
      controller.signal.throwIfAborted();
      await Promise.race([
        evaluate({ submission, token, signal: controller.signal }),
        whenAborted(controller.signal),
      ]);
    } catch (err) {
      const reason = controller.signal.aborted ? controller.signal.reason.message : undefined;
      logger.warn({ submissionId, reason, ...kindOf(err) }, 'Evaluation did not finish');
    } finally {
      stopRenewing();
      inFlight.delete(controller);
    }

    // Matches nothing if the handler settled it, or the lease is no longer ours.
    // If this write fails the lease expires and the sweeper releases it.
    const state = await releaseSubmission(submissionId, { token, now: clock.now() });
    if (!state) return 'settled';
    logger.warn({ submissionId, state, claims: submission.claims }, 'Claim ended without a result');
    return state;
  }

  return {
    process,
    /** Take no new work, and abort what is running so each claim is released. */
    stop() {
      stopping = true;
      for (const controller of inFlight) {
        controller.abort(new Error(STOP_REASONS.SHUTDOWN));
      }
    },
  };
}
