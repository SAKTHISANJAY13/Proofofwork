import mongoose from 'mongoose';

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
 * Connect to MongoDB. If the server is unreachable the API keeps running and retries
 * with exponential backoff (readiness reports 503 meanwhile). A malformed URI is a
 * configuration error and is rethrown so startup fails.
 * Once connected, the MongoDB driver handles reconnection by itself.
 */
export async function connectDb(uri, logger, { autoIndex = true } = {}) {
  const conn = mongoose.connection;
  conn.on('connected', () => logger.info('MongoDB connected'));
  conn.on('disconnected', () => logger.warn('MongoDB disconnected'));
  conn.on('reconnected', () => logger.info('MongoDB reconnected'));
  conn.on('error', (err) => logger.error({ err: err.message }, 'MongoDB connection error'));

  let attempt = 0;
  const tryConnect = async () => {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000, autoIndex });
    } catch (err) {
      if (FATAL_ERRORS.has(err.name)) throw err;
      if (stopped) return;
      attempt += 1;
      const delay = Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), RETRY_MAX_MS);
      logger.warn(
        { err: err.message, attempt, retryInMs: delay },
        'MongoDB unreachable; retrying in background',
      );
      retryTimer = setTimeout(() => void tryConnect().catch(() => {}), delay);
    }
  };

  await tryConnect();
}

export async function disconnectDb() {
  stopped = true;
  if (retryTimer) clearTimeout(retryTimer);
  await mongoose.disconnect();
}
