import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { QUEUES } from '@proofwork/shared/queues';
import { decodeKey32 } from '@proofwork/shared/crypto';
import { createEmailProcessor } from '../processors/email.js';
import { createEvaluationProcessor } from '../processors/evaluation.js';
import { createConsoleTransport } from '../email/transport.js';

const systemClock = Object.freeze({ now: () => new Date() });

/**
 * Queue consumers, by role (docs/architecture.md §6):
 *   jobs      → 'email' (Phase 3); 'evidence' comes later
 *   execution → 'evaluation', only when given a handler. The product has none until
 *               Phase 8, so nothing is consumed and submissions stay queued.
 *
 * stop() lets running email jobs finish, aborts evaluations so their claims are
 * released, and closes the connections.
 *
 * @param {object} deps
 * @param {string[]} deps.roles
 * @param {object} deps.env
 * @param {import('pino').Logger} deps.logger
 * @param {Function | null} [deps.evaluate] see processors/evaluation.js. The caller
 *   must have connected to MongoDB if it passes one
 * @param {object} [deps.evaluation] clock and lease timing for that processor
 */
export function createQueueConsumers({ roles, env, logger, evaluate = null, evaluation = {} }) {
  const workers = [];
  const connections = [];
  let evaluator = null;

  /** BullMQ workers need a dedicated connection with maxRetriesPerRequest: null. */
  function connect(connectionName, options = {}) {
    const connection = new Redis(env.REDIS_URL, { connectionName, ...options });
    connections.push(connection);
    return connection;
  }

  function consume(queue, processor, { connectionName, concurrency, label }) {
    const worker = new Worker(queue, processor, {
      connection: connect(connectionName, { maxRetriesPerRequest: null }),
      concurrency,
    });
    worker.on('failed', (job, err) =>
      logger.error(
        { jobId: job?.id, attempts: job?.attemptsMade, err: err.message },
        `${label} job failed`,
      ),
    );
    worker.on('error', (err) => logger.error({ err: err.message }, `${label} worker error`));
    workers.push(worker);
    logger.info({ queue }, 'Consuming queue');
  }

  return {
    async start() {
      if (roles.includes('jobs')) {
        const processor = createEmailProcessor({
          env,
          logger,
          // A second connection serves the processor's own commands.
          redis: connect('worker-email-cmd'),
          jobKey: decodeKey32(env.JOB_PAYLOAD_KEY),
          transport: createConsoleTransport({ from: env.EMAIL_FROM }),
        });
        consume(QUEUES.EMAIL, processor, {
          connectionName: 'worker-email',
          concurrency: 2,
          label: 'Email',
        });
      }
      if (roles.includes('execution')) {
        if (!evaluate) {
          logger.info('Execution role: no evaluator installed (Phase 8); submissions stay queued');
        } else {
          evaluator = createEvaluationProcessor({
            clock: systemClock,
            ...evaluation,
            evaluate,
            logger,
            workerId: `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
          });
          consume(QUEUES.EVALUATION, evaluator.process, {
            connectionName: 'worker-evaluation',
            concurrency: 1,
            label: 'Evaluation',
          });
        }
      }
    },

    async stop() {
      // close() stops taking jobs at once and then waits for running ones, so the
      // evaluator is told to stop after it.
      const closing = workers.map((w) => w.close());
      evaluator?.stop();
      await Promise.all(closing);
      for (const c of connections) c.disconnect();
      logger.info('Queue consumers stopped');
    },
  };
}
