import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { Redis } from 'ioredis';
import { createEngine } from '../worker/src/sandbox/engine.js';
import { E2E, WITH_SANDBOX } from './config.js';

/**
 * The worker's sandbox settings. Set either way, so that worker/.env can't change
 * what these tests do.
 */
async function sandboxEnv() {
  if (!WITH_SANDBOX) return { SANDBOX_DOCKER_SOCKET: '', SANDBOX_IMAGE: '' };
  const socketPath = join(homedir(), '.lima', 'proofwork-sandbox', 'sock', 'docker.sock');
  const image = await createEngine({ socketPath }).inspectImage('proofwork-sandbox:build');
  if (!image) throw new Error('No sandbox image: npm run sandbox:up && npm run sandbox:build');
  return { SANDBOX_DOCKER_SOCKET: socketPath, SANDBOX_IMAGE: image.Id };
}

/**
 * 1. Reset the E2E database and Redis db 1 (never the development ones).
 * 2. Start the worker (it has no HTTP port, so Playwright's webServer can't wait on
 *    it) with stdout going to a log file the tests read emails from.
 * Returns the teardown that stops the worker.
 */
export default async function globalSetup() {
  if (!E2E.mongoUri.includes('/proofwork_e2e'))
    throw new Error('Refusing to reset a non-E2E database');
  await mongoose.connect(E2E.mongoUri, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  // Dropping the database drops every index (including the unique ones), and the API
  // has already started by now, so create them here, then load the skill taxonomy.
  const backend = fileURLToPath(new URL('../backend/', import.meta.url));
  for (const script of ['src/scripts/ensureIndexes.js', 'src/scripts/seedSkills.js']) {
    execFileSync(process.execPath, [script], {
      cwd: backend,
      env: { ...process.env, MONGODB_URI: E2E.mongoUri },
      stdio: 'pipe',
    });
  }

  const redis = new Redis(E2E.redisUrl);
  await redis.flushdb(); // db 1 only
  redis.disconnect();

  const logPath = fileURLToPath(E2E.workerLog);
  mkdirSync(fileURLToPath(new URL('.', E2E.workerLog)), { recursive: true });
  const out = createWriteStream(logPath, { flags: 'w' });
  const worker = spawn(process.execPath, ['src/index.js'], {
    cwd: fileURLToPath(new URL('../worker/', import.meta.url)),
    env: {
      ...process.env,
      NODE_ENV: 'development',
      LOG_LEVEL: WITH_SANDBOX ? 'info' : 'warn',
      // As in development. Without a sandbox the execution role consumes nothing.
      WORKER_ROLES: 'execution,jobs',
      ...(await sandboxEnv()),
      SWEEP_INTERVAL_MS: '1000',
      EVIDENCE_INTERVAL_MS: '500',
      MONGODB_URI: E2E.mongoUri,
      REDIS_URL: E2E.redisUrl,
      APP_BASE_URL: E2E.frontendUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  worker.stdout.pipe(out);
  worker.stderr.pipe(out);

  return async () => {
    worker.kill('SIGTERM');
    await new Promise((resolve) => worker.once('exit', resolve));
  };
}
