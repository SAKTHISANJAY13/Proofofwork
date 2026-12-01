import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { SUBMISSION_TIMING } from '@proofwork/shared/constants';
import { QUEUES, createRecoveringQueue, deliverValidationJob } from '@proofwork/shared/queues';
import { createLoop } from '../submissions/loop.js';
import { createValidationSweeper } from './sweeper.js';

/**
 * The execution role's validation sweep on a timer, with its own Redis connection
 * that fails fast rather than holding commands while Redis is away.
 */
export function createValidationSweep({ redisUrl, imageId, logger, intervalMs }) {
  let connection;
  let producer;
  let loop;

  return {
    start() {
      connection = new Redis(redisUrl, {
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        connectionName: 'worker-validation-sweep',
      });
      connection.on('error', (err) =>
        logger.warn({ err: err.message }, 'Validation sweep Redis error'),
      );
      producer = createRecoveringQueue(() => {
        const queue = new Queue(QUEUES.VALIDATION, { connection });
        queue.on('error', () => {}); // the connection reports its own errors
        return queue;
      });
      const sweep = createValidationSweeper({
        imageId,
        deliver: (id) =>
          deliverValidationJob(producer.get(), id, {
            timeoutMs: SUBMISSION_TIMING.DELIVERY_TIMEOUT_MS,
          }),
        logger,
      });
      loop = createLoop({
        task: sweep,
        intervalMs,
        // The next run tries again.
        onError: (err) => logger.debug({ err: err.message }, 'Validation sweep failed'),
      });
      loop.start();
    },

    async stop() {
      await loop?.stop();
      // Disconnect first: closing a queue whose Redis is away would wait for it.
      connection?.disconnect();
      await producer?.close().catch(() => {});
    },
  };
}
