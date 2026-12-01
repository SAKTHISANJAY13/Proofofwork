import { Queue } from 'bullmq';
import { SUBMISSION_TIMING } from '@proofwork/shared/constants';
import { QUEUES, createRecoveringQueue, deliverValidationJob } from '@proofwork/shared/queues';

/**
 * Producer side of the validation queue: an administrator asks for a published
 * version to be checked. The API only asks; the worker's sandbox runs the solution.
 */
export function createValidationQueue(
  connection,
  { timeoutMs = SUBMISSION_TIMING.DELIVERY_TIMEOUT_MS } = {},
) {
  const producer = createRecoveringQueue(() => {
    const queue = new Queue(QUEUES.VALIDATION, { connection });
    // Connection errors are logged by the Redis client; requests report their own.
    queue.on('error', () => {});
    return queue;
  });
  return {
    /** Resolves once the queue holds a job for the version; rejects otherwise. */
    async request(challengeVersionId) {
      await deliverValidationJob(producer.get(), challengeVersionId, { timeoutMs });
    },
    close: () => producer.close(),
  };
}
