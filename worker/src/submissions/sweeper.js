import {
  findDueSubmissions,
  holdForDelivery,
  recordDelivery,
  recordDeliveryFailure,
  releaseExpiredLeases,
} from '@proofwork/shared/submissions';

const BATCH = 100;
const MAX_BATCHES = 10;

/**
 * Recovery (docs/submission-lifecycle.md): MongoDB says what needs doing, so anything
 * Redis lost, the API couldn't deliver or a dead worker held is picked up again.
 * Stateless, and safe to run in several processes at once: every step is a
 * conditional update and delivering is idempotent. Never uses or resets a claim.
 *
 * @param {object} deps
 * @param {(submissionId: string) => Promise<unknown>} deps.deliver rejects on failure
 */
export function createSweeper({ deliver, clock, logger, batch = BATCH }) {
  /** @returns {Promise<boolean>} false once the queue stops answering */
  async function deliverDue(due, report) {
    for (const submission of due) {
      // Another sweeper got there first, or it has been claimed or deleted since.
      if (!(await holdForDelivery(submission, { now: clock.now() }))) continue;
      const submissionId = String(submission._id);
      try {
        await deliver(submissionId);
      } catch (err) {
        await recordDeliveryFailure(submission, { now: clock.now() });
        report.deliveryFailed += 1;
        logger.warn({ submissionId, err: err.message }, 'Could not queue a submission');
        return false; // the rest stay due; don't wait on each of them
      }
      await recordDelivery(submission, { now: clock.now() });
      report.delivered += 1;
    }
    return true;
  }

  return async function sweep() {
    const released = await releaseExpiredLeases({ now: clock.now(), limit: batch });
    const report = {
      requeued: released.requeued.length,
      failed: released.failed.length,
      delivered: 0,
      deliveryFailed: 0,
    };
    for (const submissionId of released.requeued) {
      logger.warn({ submissionId }, 'Lease expired; submission queued again');
    }
    for (const submissionId of released.failed) {
      logger.error({ submissionId }, 'Lease expired on the last claim; submission failed');
    }

    for (let i = 0; i < MAX_BATCHES; i += 1) {
      const due = await findDueSubmissions({ now: clock.now(), limit: batch });
      if (!(await deliverDue(due, report)) || due.length < batch) break;
    }

    if (Object.values(report).some(Boolean)) logger.info(report, 'Submission sweep');
    return report;
  };
}
