import { randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import pino from 'pino';
import request from 'supertest';
import { inject } from 'vitest';
import * as models from '@proofwork/shared/models';
import { decodeKey32, openSealed } from '@proofwork/shared/crypto';
import { emailJobSchema } from '@proofwork/shared/queues';
import { createApp } from '../app.js';
import { parseEnv } from '../config/env.js';
import { hashPassword } from '../lib/passwords.js';

export const silentLogger = pino({ level: 'silent' });

/** Valid test environment with random secrets. */
export function testEnv(overrides = {}) {
  const s = () => randomBytes(48).toString('base64url');
  return parseEnv({
    NODE_ENV: 'test',
    FRONTEND_URL: 'http://localhost:5173',
    MONGODB_URI: 'mongodb://unused-in-tests:27017/x',
    REDIS_URL: 'redis://unused-in-tests:6379',
    JWT_ACCESS_SECRET: s(),
    CSRF_SECRET: s(),
    TOKEN_HMAC_SECRET: s(),
    JOB_PAYLOAD_KEY: randomBytes(32).toString('base64'),
    ...overrides,
  });
}

/** Connect to a fresh database on the shared in-memory replica set and build indexes. */
export async function connectTestDb() {
  await mongoose.connect(inject('mongoUri'), { dbName: `t_${randomUUID().slice(0, 8)}` });
  await Promise.all(Object.values(models).map((m) => m.syncIndexes()));
}

export async function disconnectTestDb() {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

export async function clearDb() {
  // Through the driver: some models refuse deletes that tests need to make.
  await Promise.all(Object.values(models).map((m) => m.collection.deleteMany({})));
}

/** A clock tests can move forward. Starts at the real current time. */
export function createTestClock(start = Date.now()) {
  let t = start;
  return {
    now: () => new Date(t),
    advance(ms) {
      t += ms;
    },
  };
}

/** Records jobs instead of using Redis; validates them with the real schema. */
export function createFakeEmailQueue() {
  const jobs = [];
  return {
    jobs,
    failNext: false,
    async enqueue(job) {
      if (this.failNext) {
        this.failNext = false;
        throw new Error('queue down');
      }
      jobs.push(emailJobSchema.parse(job));
    },
    async close() {},
  };
}

/** Records deliveries instead of using Redis; `fail` makes the next ones fail. */
export function createFakeSubmissionQueue() {
  const delivered = [];
  return {
    delivered,
    fail: false,
    async deliver(submissionId) {
      if (this.fail) throw new Error('queue down');
      delivered.push(submissionId);
    },
    async close() {},
  };
}

/** Records requests to check a version; `fail` makes the next ones fail. */
export function createFakeValidationQueue() {
  const requested = [];
  return {
    requested,
    fail: false,
    async request(challengeVersionId) {
      if (this.fail) throw new Error('queue down');
      requested.push(challengeVersionId);
    },
    async close() {},
  };
}

/** What the operations page reads from Redis; `fail` makes reading it fail. */
export function createFakeOperationsProbe() {
  const empty = { waiting: 0, active: 0, delayed: 0 };
  return {
    beats: [],
    counts: { email: empty, evaluation: empty, validation: empty },
    fail: false,
    async workers() {
      if (this.fail) throw new Error('redis down');
      return this.beats;
    },
    async queues() {
      if (this.fail) throw new Error('redis down');
      return this.counts;
    },
    async close() {},
  };
}

/** Build an app wired for tests. Returns the app plus the knobs tests need. */
export function buildTestApp(options = {}) {
  const env = options.env ?? testEnv();
  const clock = options.clock ?? createTestClock();
  const emailQueue = options.emailQueue ?? createFakeEmailQueue();
  const submissionQueue = options.submissionQueue ?? createFakeSubmissionQueue();
  const validationQueue = options.validationQueue ?? createFakeValidationQueue();
  const operations = options.operations ?? createFakeOperationsProbe();
  const app = createApp({
    env,
    logger: options.logger ?? silentLogger,
    health: options.health ?? {
      getDbState: () => 'connected',
      pingDb: async () => true,
      getRedisState: () => 'connected',
      pingRedis: async () => true,
    },
    emailQueue,
    submissionQueue,
    validationQueue,
    operations,
    rateLimitRedis: options.rateLimitRedis ?? null,
    clock,
    deletionSteps: options.deletionSteps,
    aiProvider: options.aiProvider ?? null,
  });

  /** Decrypt the token inside the most recent email job of a template. */
  const lastEmailToken = (template) => {
    const job = [...emailQueue.jobs].reverse().find((j) => j.template === template);
    return job?.sealedToken ? openSealed(decodeKey32(env.JOB_PAYLOAD_KEY), job.sealedToken) : null;
  };

  return {
    app,
    env,
    clock,
    emailQueue,
    submissionQueue,
    validationQueue,
    operations,
    lastEmailToken,
  };
}

/**
 * A minimal browser stand-in: stores cookies from responses (respecting Path and
 * expiry-by-Max-Age=0), sends them back on matching paths, and copies pw_csrf into
 * the X-CSRF-Token header on unsafe methods, exactly like the frontend will.
 */
export function createClient(app) {
  const jar = new Map(); // name -> { value, path }

  function store(res) {
    for (const raw of res.headers['set-cookie'] ?? []) {
      const [pair, ...attrs] = raw.split(';').map((s) => s.trim());
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const value = decodeURIComponent(pair.slice(eq + 1));
      const attr = Object.fromEntries(
        attrs.map((a) => {
          const [k, ...v] = a.split('=');
          return [k.toLowerCase(), v.join('=') || true];
        }),
      );
      const expired =
        attr['max-age'] === '0' || (attr.expires && new Date(attr.expires) <= new Date());
      if (expired || value === '') jar.delete(name);
      else jar.set(name, { value, path: attr.path ?? '/', raw });
    }
    return res;
  }

  function cookieHeader(path) {
    return [...jar.entries()]
      .filter(([, c]) => path.startsWith(c.path))
      .map(([n, c]) => `${n}=${encodeURIComponent(c.value)}`)
      .join('; ');
  }

  async function send(method, path, body, { csrf = true, headers = {} } = {}) {
    let req = request(app)[method](path);
    const cookie = cookieHeader(path);
    if (cookie) req = req.set('Cookie', cookie);
    if (csrf && method !== 'get' && jar.has('pw_csrf'))
      req = req.set('X-CSRF-Token', jar.get('pw_csrf').value);
    for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
    if (body !== undefined) req = req.send(body);
    return store(await req);
  }

  return {
    jar,
    get: (path, opts) => send('get', path, undefined, opts),
    post: (path, body, opts) => send('post', path, body, opts),
    patch: (path, body, opts) => send('patch', path, body, opts),
    put: (path, body, opts) => send('put', path, body, opts),
    del: (path, body, opts) => send('delete', path, body, opts),
    cookie: (name) => jar.get(name)?.value,
    setCookie: (name, value, path = '/') => jar.set(name, { value, path }),
    /** Fetch an anonymous CSRF token (what the frontend does on load). */
    async init() {
      await send('get', '/api/auth/csrf');
      return this;
    },
  };
}

export const STRONG_PASSWORD = 'correct horse battery staple';
export const OTHER_STRONG_PASSWORD = 'violet otters juggle quietly';

let seedPasswordHash;

/**
 * Create a user directly in the database, then sign in through the real API. For tests
 * that need more accounts than the registration rate limit allows.
 */
export async function seedUser(
  ctx,
  { email, role = 'EMPLOYER', verified = true, fullName = 'Test User' } = {},
) {
  seedPasswordHash ??= await hashPassword(STRONG_PASSWORD);
  const user = await models.User.create({
    email,
    passwordHash: seedPasswordHash,
    fullName,
    role,
    emailVerifiedAt: verified ? new Date() : null,
  });
  const client = await createClient(ctx.app).init();
  const login = await client.post('/api/auth/login', { email, password: STRONG_PASSWORD });
  if (login.status !== 200)
    throw new Error(`login failed: ${login.status} ${JSON.stringify(login.body)}`);
  return { client, user, id: String(user._id) };
}

/** Register + verify + log in a user through the real API. Returns a logged-in client. */
export async function signUp(
  ctx,
  { email, role = 'STUDENT', password = STRONG_PASSWORD, verify = true } = {},
) {
  const client = await createClient(ctx.app).init();
  const reg = await client.post('/api/auth/register', {
    email,
    password,
    fullName: 'Test User',
    role,
  });
  if (reg.status !== 202)
    throw new Error(`register failed: ${reg.status} ${JSON.stringify(reg.body)}`);
  if (verify) {
    const token = ctx.lastEmailToken('VERIFY_EMAIL');
    const v = await client.post('/api/auth/verify-email', { token });
    if (v.status !== 204) throw new Error(`verify failed: ${v.status}`);
  }
  const login = await client.post('/api/auth/login', { email, password });
  if (login.status !== 200)
    throw new Error(`login failed: ${login.status} ${JSON.stringify(login.body)}`);
  return client;
}
