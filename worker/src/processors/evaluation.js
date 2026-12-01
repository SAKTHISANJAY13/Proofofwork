import { SUBMISSION_STATE, SUBMISSION_TIMING } from '@proofwork/shared/constants';
import { Submission } from '@proofwork/shared/models';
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

/** Wait for `promise`, but no longer than `ms`. */
async function within(promise, ms) {
  let timer;
  await Promise.race([promise, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

/** Names and codes only: a message could quote what was being processed. */
const kindOf = (err) => ({ err: err?.name ?? String(err), code: err?.code });

/**
 * Coordination for one evaluation job: claim the submission, keep its lease alive
 * while a handler works, and give it back if the handler doesn't settle it.
 *
 * This code never reads, compiles or runs a submission. That is the handler's job
 * (`evaluation/evaluator.js`), which runs code only in the sandbox.
 *
 * Handler contract: `evaluate({ submission, token, signal })`.
 *   - It records its own outcome, in a write conditional on `token`, so that a handler
 *     that lost its lease can't overwrite anything.
 *   - It must stop when `signal` aborts. The processor frees the claim at once, then
 *     gives it a short while to clean up (remove its container) before going on; one
 *     that never finishes doesn't hold anything up for longer than that.
 *   - If it throws, or returns without having settled the submission, that is an
 *     infrastructure failure: the claim is used up and nothing is held against the
 *     student. After enough *faults* (failures while the platform was working) the
 *     submission is given up (P8-5).
 *
 * @param {object} options
 * @param {(submissionId: string) => Promise<boolean>} [options.admit] asked before
 *   claiming; false leaves the submission queued, with no claim used
 * @param {(err: unknown) => Promise<boolean>} [options.assess] asked after a failure:
 *   was the platform working, so that this counts as a fault? Never asked for a
 *   shutdown or a lost lease
 * @param {number} [options.cleanupGraceMs] how long a stopped handler may take to
 *   clean up before the job ends without it
 */
export function createEvaluationProcessor({
  evaluate,
  workerId,
  clock,
  logger,
  admit = async () => true,
  assess = async () => false,
  leaseMs = SUBMISSION_TIMING.LEASE_MS,
  heartbeatMs = SUBMISSION_TIMING.HEARTBEAT_MS,
  cleanupGraceMs = 5_000,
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

  /** Whether a failed evaluation counts against the submission's fault limit. */
  async function isFault(submissionId, signal, failure) {
    // Stopped on purpose: shutting down, or the claim is someone else's.
    if (signal.aborted) return false;
    try {
      return await assess(failure);
    } catch (err) {
      logger.warn({ submissionId, ...kindOf(err) }, 'Could not tell why an evaluation failed');
      return false;
    }
  }

  const stillHeld = (submissionId, token) =>
    Submission.exists({
      _id: submissionId,
      state: SUBMISSION_STATE.PROCESSING,
      'lease.token': token,
    });

  /**
   * @returns {Promise<'ignored' | 'waiting' | 'settled' | 'QUEUED' | 'INTERNAL_ERROR'>}
   */
  async function process(job) {
    const parsed = evaluationJobSchema.safeParse(job.data);
    if (!parsed.success) {
      logger.error({ jobId: job.id }, 'Ignoring an invalid evaluation job');
      return 'ignored';
    }
    const { submissionId } = parsed.data;
    if (stopping) return 'ignored'; // still queued; the sweeper offers it again
    if (!(await admit(submissionId))) {
      logger.debug({ submissionId }, 'Not ready to be evaluated; it stays queued');
      return 'waiting';
    }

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
    let failure;
    let handled = Promise.resolve();
    try {
      controller.signal.throwIfAborted();
      const work = Promise.resolve(evaluate({ submission, token, signal: controller.signal }));
      handled = work.catch(() => {});
      await Promise.race([work, whenAborted(controller.signal)]);
    } catch (err) {
      failure = err;
      const reason = controller.signal.aborted ? controller.signal.reason.message : undefined;
      logger.warn({ submissionId, reason, ...kindOf(err) }, 'Evaluation did not finish');
    } finally {
      stopRenewing();
      inFlight.delete(controller);
    }

    try {
      // The usual case: the handler settled it.
      if (!(await stillHeld(submissionId, token))) return 'settled';
      const fault = await isFault(submissionId, controller.signal, failure);
      // Matches nothing if the lease is no longer ours. If this write fails the lease
      // expires and the sweeper releases it.
      const state = await releaseSubmission(submissionId, { token, now: clock.now(), fault });
      if (!state) return 'settled';
      logger.warn(
        { submissionId, state, claims: submission.claims, fault },
        'Claim ended without a result',
      );
      return state;
    } finally {
      if (controller.signal.aborted) await within(handled, cleanupGraceMs);
    }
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
