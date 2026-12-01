/**
 * Everything the execution role needs to grade submissions, built only when a sandbox
 * is configured. Without it the worker behaves as before Phase 8: submissions are
 * delivered and stay queued.
 */
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { createExecutor } from '../execution/executor.js';
import { createSandbox } from '../sandbox/index.js';
import { createLoop } from '../submissions/loop.js';
import { createValidationSweep } from '../validation/index.js';
import { createValidationProcessor } from '../validation/processor.js';
import { createValidator } from '../validation/validator.js';
import { createEvaluator } from './evaluator.js';
import { isGradable } from './gradable.js';
import { createSandboxHealth } from './health.js';

/** How often containers left by a killed worker are looked for. */
const CLEANUP_MS = 60_000;
/** How often published versions waiting to be checked are queued. */
const VALIDATION_SWEEP_MS = 60_000;

const systemClock = Object.freeze({ now: () => new Date() });

/**
 * @param {object} options
 * @param {{ SANDBOX_DOCKER_SOCKET: string, SANDBOX_IMAGE: string, REDIS_URL: string }}
 *   options.env
 * @param {import('pino').Logger} options.logger
 * @param {object} [options.clock]
 * @param {object} [options.sandbox] for tests
 * @param {number} [options.checkIntervalMs]
 * @param {number} [options.cleanupIntervalMs]
 * @param {number} [options.validationIntervalMs]
 */
export function createGrading({
  env,
  logger,
  clock = systemClock,
  sandbox = createSandbox({
    socketPath: env.SANDBOX_DOCKER_SOCKET,
    imageId: env.SANDBOX_IMAGE,
    clock,
    logger,
  }),
  checkIntervalMs,
  cleanupIntervalMs = CLEANUP_MS,
  validationIntervalMs = VALIDATION_SWEEP_MS,
}) {
  const executor = createExecutor({ sandbox, logger });
  const health = createSandboxHealth({ executor, logger, intervalMs: checkIntervalMs });
  const workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

  const cleanup = createLoop({
    task: async () => {
      const removed = await sandbox.removeExpired();
      if (removed > 0) logger.warn({ removed }, 'Removed containers that were left behind');
    },
    intervalMs: cleanupIntervalMs,
    // The health check reports an unreachable sandbox.
    onError: (err) => logger.debug({ code: err.code }, 'Could not look for old containers'),
  });

  const validations = createValidationSweep({
    redisUrl: env.REDIS_URL,
    imageId: executor.engine.imageId,
    logger,
    intervalMs: validationIntervalMs,
  });

  return {
    executor,
    health,

    /** For `createQueueConsumers`: the handler and what surrounds it. */
    consumers: {
      evaluate: createEvaluator({ executor, clock, workerId, logger }),
      evaluation: {
        clock,
        workerId,
        admit: async (submissionId) => (await health.ready()) && isGradable(submissionId),
        assess: (err) => health.assess(err),
      },
      validation: createValidationProcessor({
        validate: createValidator({ executor, clock, logger }),
        admit: () => health.ready(),
        assess: (err) => health.assess(err),
        logger,
      }),
      gate: {
        start(onChange) {
          cleanup.start();
          validations.start();
          health.start(onChange);
        },
        async stop() {
          await Promise.all([health.stop(), cleanup.stop(), validations.stop()]);
        },
      },
    },
  };
}
