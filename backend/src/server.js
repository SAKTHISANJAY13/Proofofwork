import { loadEnv } from './config/env.js';
import { createLogger } from './config/logger.js';
import { connectDb, disconnectDb, getDbState, pingDb } from './config/db.js';
import { createRedis, getRedisState, pingRedis, waitForRedis } from './config/redis.js';
import { createEmailQueue } from './lib/emailQueue.js';
import { createSubmissionQueue } from './lib/submissionQueue.js';
import { createValidationQueue } from './lib/validationQueue.js';
import { createOperationsProbe } from './lib/operationsProbe.js';
import { createApp } from './app.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

let env;
try {
  env = loadEnv();
} catch (err) {
  // The logger depends on env, so report configuration errors directly.
  console.error(err.message); // eslint-disable-line no-console
  process.exit(1);
}

const logger = createLogger({ level: env.LOG_LEVEL, pretty: env.NODE_ENV === 'development' });

try {
  await connectDb(env.MONGODB_URI, logger, { autoIndex: env.NODE_ENV !== 'production' });
} catch (err) {
  logger.fatal({ err: err.message }, 'Invalid MongoDB configuration');
  process.exit(1);
}

const redis = createRedis(env.REDIS_URL, logger, { name: 'api' });
// Give Redis a moment to connect before building the app (the rate limiters load
// their Lua scripts at construction). If Redis is down the API still starts:
// fail-closed endpoints return 503 and the scripts load once Redis is back.
await waitForRedis(redis, 5000);
const emailQueue = createEmailQueue(redis);
const submissionQueue = createSubmissionQueue(redis);
const validationQueue = createValidationQueue(redis);
const operations = createOperationsProbe(redis);

const app = createApp({
  env,
  logger,
  health: {
    getDbState,
    pingDb,
    getRedisState: () => getRedisState(redis),
    pingRedis: () => pingRedis(redis),
  },
  emailQueue,
  submissionQueue,
  validationQueue,
  operations,
  rateLimitRedis: redis,
});

const server = app.listen(env.API_PORT, () => {
  logger.info({ port: env.API_PORT, env: env.NODE_ENV }, 'API listening');
});

server.on('error', (err) => {
  logger.fatal({ err: err.message }, 'HTTP server failed to start');
  process.exit(1);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down API');

  // If something hangs (e.g. a stuck connection), force exit rather than hang forever.
  const forceExit = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  try {
    // Stop accepting new connections and wait for in-flight requests to finish.
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    await emailQueue.close();
    await submissionQueue.close();
    await validationQueue.close();
    await operations.close();
    redis.disconnect();
    await disconnectDb();
    logger.info('API stopped cleanly');
    process.exit(0);
  } catch (err) {
    logger.error({ err: err.message }, 'Error during shutdown');
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  void shutdown('unhandledRejection');
});
