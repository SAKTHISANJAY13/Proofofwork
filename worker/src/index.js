import mongoose from 'mongoose';
import { modelsMissingIndexes } from '@proofwork/shared/indexes';
import * as models from '@proofwork/shared/models';
import { loadEnv } from './config/env.js';
import { maybeRunHostedDnsDiagnostics } from './dnsDiagnostics.js';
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
      intervals: env.WORKER_ROLES.includes('jobs')
        ? { recovery: env.SWEEP_INTERVAL_MS, evidence: env.EVIDENCE_INTERVAL_MS }
        : {},
      consumers: () => consumers.capabilities(),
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
// Without this Node prints the whole error, data included, as it exits.
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  // Not 0: a supervisor must see a crash, not a deliberate stop.
  void shutdown('unhandledRejection', 1);
});

logger.info({ env: env.NODE_ENV }, 'Worker starting');
// TEMPORARY (HOSTED_DNS_DIAGNOSTICS=true): look up the hosts before connecting. Remove with dnsDiagnostics.js.
await maybeRunHostedDnsDiagnostics({ env, logger });
if (usesDb) {
  mongoose.set('bufferCommands', false);
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 10_000, autoIndex: false });
  logger.info('MongoDB connected');
  // As the API does (F12): results and evidence depend on unique indexes.
  if (env.NODE_ENV === 'production') {
    const missing = await modelsMissingIndexes(Object.values(models));
    if (missing.length) {
      logger.fatal({ models: missing }, 'Database indexes are missing; run npm run db:indexes');
      process.exit(1);
    }
  }
}
await consumers.start();
recovery?.start();
evidence?.start();
heartbeat?.start();
logger.info('Worker started');
