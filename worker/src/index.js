import mongoose from 'mongoose';
import { loadEnv } from './config/env.js';
import { createLogger } from './config/logger.js';
import { createGrading } from './evaluation/runtime.js';
import { createEvidenceUpdates } from './evidence/index.js';
import { createHeartbeat, sandboxProbe } from './heartbeat/index.js';
import { createShutdown } from './lifecycle.js';
import { createQueueConsumers } from './queues/index.js';
import { createSubmissionRecovery } from './submissions/index.js';

let env;
try {
  env = loadEnv();
} catch (err) {
  console.error(err.message); // eslint-disable-line no-console
  process.exit(1);
}

const logger = createLogger({
  level: env.LOG_LEVEL,
  pretty: env.NODE_ENV === 'development',
  roles: env.WORKER_ROLES,
});

// Submissions are evaluated only with a sandbox configured (validated in env.js).
const grading =
  env.WORKER_ROLES.includes('execution') && env.SANDBOX_IMAGE
    ? createGrading({ env, logger })
    : null;
const usesDb = env.WORKER_ROLES.includes('jobs') || grading !== null;
const consumers = createQueueConsumers({
  roles: env.WORKER_ROLES,
  env,
  logger,
  ...grading?.consumers,
});
// Says this process is alive, for the admin operations page.
const heartbeat = env.REDIS_URL
  ? createHeartbeat({
      redisUrl: env.REDIS_URL,
      roles: env.WORKER_ROLES,
      sandbox: sandboxProbe(env.WORKER_ROLES, grading?.health),
      logger,
    })
  : null;
const recovery = env.WORKER_ROLES.includes('jobs')
  ? createSubmissionRecovery({ env, logger, onSuccess: () => heartbeat?.succeeded('recovery') })
  : null;
const evidence = env.WORKER_ROLES.includes('jobs')
  ? createEvidenceUpdates({ env, logger, onSuccess: () => heartbeat?.succeeded('evidence') })
  : null;

const shutdown = createShutdown({
  logger,
  tasks: [
    () => heartbeat?.stop(),
    () => recovery?.stop(),
    () => evidence?.stop(),
    () => consumers.stop(),
    () => (usesDb ? mongoose.disconnect() : undefined),
  ],
});

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  void shutdown('unhandledRejection');
});

logger.info({ env: env.NODE_ENV }, 'Worker starting');
if (usesDb) {
  mongoose.set('bufferCommands', false);
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 10_000, autoIndex: false });
  logger.info('MongoDB connected');
}
await consumers.start();
recovery?.start();
evidence?.start();
heartbeat?.start();
logger.info('Worker started');
