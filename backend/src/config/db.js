import mongoose from 'mongoose';
import { modelsMissingIndexes } from '@proofwork/shared/indexes';

// Fail fast instead of silently queueing queries while disconnected.
mongoose.set('bufferCommands', false);
mongoose.set('strictQuery', true);

const READY_STATES = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };
const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 30000;

// Errors that mean the configuration is wrong, so retrying cannot help.
const FATAL_ERRORS = new Set(['MongoParseError', 'MongoAPIError']);

let retryTimer = null;
let stopped = false;

/** @returns {'disconnected'|'connected'|'connecting'|'disconnecting'} */
export function getDbState() {
  return READY_STATES[mongoose.connection.readyState] ?? 'disconnected';
}

/** Round-trip check used by the readiness endpoint. Resolves true/false, never throws. */
export async function pingDb(timeoutMs = 1000) {
  if (mongoose.connection.readyState !== 1) return false;
  try {
    await Promise.race([
      mongoose.connection.db.admin().ping(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('ping timeout')), timeoutMs)),
    ]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Build missing indexes (`create`), or only report them. This can't be left to
 * Mongoose's automatic attempt: models are compiled before the connection opens and
 * queries aren't buffered, so that attempt always fails.
 *
 * Nothing is ever dropped or changed. An index that exists with different options is
 * reported; `npm run db:indexes` is the deliberate way to replace it.
 */
export async function prepareIndexes(logger, { create }) {
  for (const model of Object.values(mongoose.models)) {
    // Marks the automatic attempt's failure as handled, so that errors from here on
    // are only returned, not also thrown as events.
    await model.init().catch(() => {});
    try {
      if (create) {
        await model.createIndexes();
      } else {
        const { toCreate } = await model.diffIndexes();
        if (toCreate.length) {
          logger.warn(
            { model: model.modelName, missing: toCreate },
            'Database indexes are missing; run npm run db:indexes',
          );
        }
      }
    } catch (err) {
      // Not err.message: a duplicate-key message quotes stored values.
      logger.error(
        { model: model.modelName, code: err.codeName ?? err.name },
        'Database indexes could not be prepared; run npm run db:indexes',
      );
    }
  }
}

/**
 * Connect to MongoDB. If the server is unreachable the API keeps running and retries
 * with exponential backoff (readiness reports 503 meanwhile). A malformed URI is a
 * configuration error and is rethrown so startup fails.
 * Once connected, the MongoDB driver handles reconnection by itself.
 *
 * After connecting, missing indexes are built when `autoIndex` is set (development).
 * Otherwise nothing is built (production runs `npm run db:indexes` per deploy): they
 * are reported, and `onIndexesMissing` lets the server refuse to run without them.
 */
export async function connectDb(uri, logger, { autoIndex = true, onIndexesMissing } = {}) {
  const conn = mongoose.connection;
  conn.on('connected', () => logger.info('MongoDB connected'));
  conn.on('disconnected', () => logger.warn('MongoDB disconnected'));
  conn.on('reconnected', () => logger.info('MongoDB reconnected'));
  conn.on('error', (err) => logger.error({ err }, 'MongoDB connection error'));

  let attempt = 0;
  const tryConnect = async () => {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000, autoIndex: false });
    } catch (err) {
      if (FATAL_ERRORS.has(err.name)) throw err;
      if (stopped) return;
      attempt += 1;
      const delay = Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), RETRY_MAX_MS);
      logger.warn(
        { err, attempt, retryInMs: delay },
        'MongoDB unreachable; retrying in background',
      );
      retryTimer = setTimeout(() => void tryConnect().catch(() => {}), delay);
      return;
    }
    await prepareIndexes(logger, { create: autoIndex });
    if (!autoIndex && onIndexesMissing) {
      const missing = await modelsMissingIndexes(Object.values(mongoose.models));
      if (missing.length) onIndexesMissing(missing);
    }
  };

  await tryConnect();
}

export async function disconnectDb() {
  stopped = true;
  if (retryTimer) clearTimeout(retryTimer);
  await mongoose.disconnect();
}
