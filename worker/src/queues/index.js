import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { CAPABILITY_STATE } from '@proofwork/shared/constants';
import { QUEUES } from '@proofwork/shared/queues';
import { decodeKey32 } from '@proofwork/shared/crypto';
import { createEmailProcessor } from '../processors/email.js';
import { createEvaluationProcessor } from '../processors/evaluation.js';
import { createTransport } from '../email/transport.js';
import { createEmailRecorder } from '../email/stats.js';

const systemClock = Object.freeze({ now: () => new Date() });

/**
 * Queue consumers, by role (docs/architecture.md §6):
 *   jobs      → 'email', unless EMAIL_TRANSPORT is 'none': then nothing consumes it
 *               and its jobs wait untouched, with no attempt used
 *   execution → 'evaluation' and 'validation', only when given handlers, which exist
 *               only when a sandbox is configured. Without them nothing is consumed
 *               and submissions stay queued.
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
 * @param {object} [deps.evaluation] further options for that processor
 * @param {{ send: Function } | null} [deps.transport] for tests; otherwise the
 *   configured one
 * @param {{ process: Function, stop: () => void } | null} [deps.validation] checks
 *   published challenge versions (validation/processor.js)
 * @param {{ start: (onChange: (usable: boolean) => void) => void,
 *   stop: () => Promise<void> } | null} [deps.gate] if given, the execution role's
 *   jobs are taken only while it says the sandbox is usable
 */
export function createQueueConsumers({
  roles,
  env,
  logger,
  evaluate = null,
  evaluation = {},
  validation = null,
  gate = null,
  transport = null,
}) {
  const workers = [];
  const connections = [];
  let evaluator = null;
  let emailWorker = null;
  let evaluationWorker = null;
  let emailFailing = false;

  /** Whether a consumer is taking jobs. A paused or closed one is not. */
  const consuming = (worker) =>
    worker?.isRunning() && !worker.isPaused() && worker.proofworkConnection.status === 'ready'
      ? CAPABILITY_STATE.OK
      : CAPABILITY_STATE.STOPPED;

  /** BullMQ workers need a dedicated connection with maxRetriesPerRequest: null. */
  function connect(connectionName, options = {}) {
    const connection = new Redis(env.REDIS_URL, { connectionName, ...options });
    connections.push(connection);
    return connection;
  }

  function consume(queue, processor, { connectionName, concurrency, label, waiting = false }) {
    const connection = connect(connectionName, { maxRetriesPerRequest: null });
    const worker = new Worker(queue, processor, {
      connection,
      concurrency,
      autorun: !waiting,
    });
    worker.proofworkConnection = connection;
    // The job's lock ran out (a crashed or frozen worker). BullMQ queues it once more.
    worker.on('stalled', (jobId) => logger.warn({ jobId }, `${label} job stalled`));
    worker.on('failed', (job, err) =>
      logger.error({ jobId: job?.id, attempts: job?.attemptsMade, err }, `${label} job failed`),
    );
    worker.on('error', (err) => logger.error({ err }, `${label} worker error`));
    workers.push(worker);
    if (!waiting) logger.info({ queue }, 'Consuming queue');
    return worker;
  }

  /** Take jobs only while the gate allows. Waiting jobs stay in the queue. */
  function follow(worker, label) {
    return (usable) => {
      const change = usable ? worker.resume() : worker.pause(true);
      Promise.resolve(change).catch((err) =>
        logger.error({ err }, `Could not ${usable ? 'resume' : 'pause'} ${label}`),
      );
    };
  }

  return {
    /** For the heartbeat: only what this process's roles do. */
    capabilities() {
      const state = {};
      if (roles.includes('jobs') && env.EMAIL_TRANSPORT === 'none') {
        state.email = CAPABILITY_STATE.DISABLED;
      } else if (roles.includes('jobs')) {
        const email = consuming(emailWorker);
        state.email =
          email === CAPABILITY_STATE.OK && emailFailing ? CAPABILITY_STATE.FAILING : email;
      }
      if (roles.includes('execution')) state.evaluation = consuming(evaluationWorker);
      return state;
    },

    async start() {
      if (roles.includes('jobs') && env.EMAIL_TRANSPORT === 'none') {
        logger.warn(
          'Email delivery is disabled: nothing is sent, and email jobs wait in the queue',
        );
      } else if (roles.includes('jobs')) {
        const count = createEmailRecorder({ logger });
        const processor = createEmailProcessor({
          env,
          logger,
          // A second connection serves the processor's own commands.
          redis: connect('worker-email-cmd'),
          jobKey: decodeKey32(env.JOB_PAYLOAD_KEY),
          transport: transport ?? createTransport(env),
          record: (template, outcome) => {
            if (outcome !== 'dropped') emailFailing = outcome !== 'accepted';
            return count(template, outcome);
          },
        });
        emailWorker = consume(QUEUES.EMAIL, processor, {
          connectionName: 'worker-email',
          concurrency: 2,
          label: 'Email',
        });
      }
      if (roles.includes('execution')) {
        if (!evaluate) {
          logger.info('Execution role: no sandbox configured; submissions stay queued');
        } else {
          evaluator = createEvaluationProcessor({
            clock: systemClock,
            workerId: `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
            ...evaluation,
            evaluate,
            logger,
          });
          const waiting = gate !== null;
          evaluationWorker = consume(QUEUES.EVALUATION, evaluator.process, {
            connectionName: 'worker-evaluation',
            concurrency: 1,
            label: 'Evaluation',
            waiting,
          });
          const sandboxed = [evaluationWorker];
          if (validation) {
            sandboxed.push(
              consume(QUEUES.VALIDATION, validation.process, {
                connectionName: 'worker-validation',
                concurrency: 1,
                label: 'Validation',
                waiting,
              }),
            );
          }
          const followers = sandboxed.map((worker) => follow(worker, 'the sandbox queues'));
          gate?.start((usable) => followers.forEach((set) => set(usable)));
        }
      }
    },

    async stop() {
      // The gate stops resuming at once; its checks end while the rest stops.
      const gated = gate?.stop();
      // close() stops taking jobs at once and then waits for running ones, so the
      // evaluator is told to stop after it.
      const closing = workers.map((w) => w.close());
      evaluator?.stop();
      validation?.stop();
      await Promise.all([...closing, gated]);
      for (const c of connections) c.disconnect();
      logger.info('Queue consumers stopped');
    },
  };
}
