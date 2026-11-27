import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { QUEUES } from '@proofwork/shared/queues';
import { decodeKey32 } from '@proofwork/shared/crypto';
import { createEmailProcessor } from '../processors/email.js';
import { createConsoleTransport } from '../email/transport.js';

/**
 * Queue consumers, by role (docs/architecture.md §6):
 *   jobs      → 'email' (Phase 3); 'evidence', 'maintenance' come later
 *   execution → 'evaluation' (Phase 7/8): nothing to consume yet
 *
 * stop() calls worker.close(), which waits for in-flight jobs to finish.
 *
 * @param {{ roles: string[], env: object, logger: import('pino').Logger }} deps
 */
export function createQueueConsumers({ roles, env, logger }) {
  const workers = [];
  const connections = [];

  return {
    async start() {
      if (roles.includes('jobs')) {
        // BullMQ workers need a dedicated connection with maxRetriesPerRequest: null
        // (blocking commands). A second connection serves the processor's own commands.
        const workerConn = new Redis(env.REDIS_URL, {
          maxRetriesPerRequest: null,
          connectionName: 'worker-email',
        });
        const commandConn = new Redis(env.REDIS_URL, { connectionName: 'worker-email-cmd' });
        connections.push(workerConn, commandConn);

        const processor = createEmailProcessor({
          env,
          logger,
          redis: commandConn,
          jobKey: decodeKey32(env.JOB_PAYLOAD_KEY),
          transport: createConsoleTransport({ from: env.EMAIL_FROM }),
        });
        const worker = new Worker(QUEUES.EMAIL, processor, {
          connection: workerConn,
          concurrency: 2,
        });
        worker.on('failed', (job, err) =>
          logger.error(
            { jobId: job?.id, attempts: job?.attemptsMade, err: err.message },
            'Email job failed',
          ),
        );
        worker.on('error', (err) => logger.error({ err: err.message }, 'Email worker error'));
        workers.push(worker);
        logger.info({ queue: QUEUES.EMAIL }, 'Consuming queue');
      }
      if (roles.includes('execution')) {
        logger.info('Execution role: no queues to consume until Phase 7');
      }
    },

    async stop() {
      await Promise.all(workers.map((w) => w.close()));
      for (const c of connections) c.disconnect();
      logger.info('Queue consumers stopped');
    },
  };
}
