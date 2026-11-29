import { Queue } from 'bullmq';
import { SUBMISSION_TIMING } from '@proofwork/shared/constants';
import { QUEUES, createRecoveringQueue, deliverEvaluationJob } from '@proofwork/shared/queues';

/**
 * Producer side of the evaluation queue. A student never waits longer than the
 * timeout for it: the submission is already stored, and the worker's sweeper
 * delivers whatever this couldn't (P7-3).
 */
export function createSubmissionQueue(
  connection,
  { timeoutMs = SUBMISSION_TIMING.DELIVERY_TIMEOUT_MS } = {},
) {
  const producer = createRecoveringQueue(() => {
    const queue = new Queue(QUEUES.EVALUATION, { connection });
    // Connection errors are logged by the Redis client; deliveries report their own.
    queue.on('error', () => {});
    return queue;
  });
  return {
    /** Resolves once the queue holds a job for the submission; rejects otherwise. */
    async deliver(submissionId) {
      await deliverEvaluationJob(producer.get(), submissionId, { timeoutMs });
    },
    close: () => producer.close(),
  };
}
