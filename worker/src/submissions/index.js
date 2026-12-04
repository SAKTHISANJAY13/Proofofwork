import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { SUBMISSION_TIMING } from '@proofwork/shared/constants';
import { QUEUES, createRecoveringQueue, deliverEvaluationJob } from '@proofwork/shared/queues';
import { createLoop } from './loop.js';
import { createSweeper } from './sweeper.js';

const systemClock = Object.freeze({ now: () => new Date() });

/**
 * The jobs role's part of submissions: the recovery sweep on a timer. It needs the
 * MongoDB connection the caller opened, and its own Redis connection that fails fast
 * rather than holding commands while Redis is away.
 */
export function createSubmissionRecovery({ env, logger, clock = systemClock, onSuccess }) {
  let connection;
  let producer;
  let loop;

  return {
    start() {
      connection = new Redis(env.REDIS_URL, {
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        connectionName: 'worker-sweeper',
      });
      connection.on('error', (err) => logger.warn({ err: err.message }, 'Sweeper Redis error'));
      producer = createRecoveringQueue(() => {
        const queue = new Queue(QUEUES.EVALUATION, { connection });
        queue.on('error', () => {}); // the connection reports its own errors
        return queue;
      });
      const sweep = createSweeper({
        deliver: (id) =>
          deliverEvaluationJob(producer.get(), id, {
            timeoutMs: SUBMISSION_TIMING.DELIVERY_TIMEOUT_MS,
          }),
        clock,
        logger,
      });
      loop = createLoop({
        task: async () => {
          await sweep();
          onSuccess?.();
        },
        intervalMs: env.SWEEP_INTERVAL_MS,
        onError: (err) => logger.error({ err: err.message }, 'Submission sweep failed'),
      });
      loop.start();
      logger.info({ intervalMs: env.SWEEP_INTERVAL_MS }, 'Recovering submissions');
    },

    async stop() {
      await loop?.stop();
      // Disconnect first: closing a queue whose Redis is away would wait for it.
      connection?.disconnect();
      await producer?.close().catch(() => {});
    },
  };
}
