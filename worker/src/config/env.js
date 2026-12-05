import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';
import { mongoUriProblem, publicUrlProblem, redisUrlProblem } from '@proofwork/shared/config';

export const WORKER_ROLES = ['execution', 'jobs'];

const rolesSchema = z
  .string()
  .default('execution,jobs')
  .transform((value) => [
    ...new Set(
      value
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean),
    ),
  ])
  .pipe(z.array(z.enum(WORKER_ROLES)).min(1, 'at least one role is required'));

/** An optional setting; left empty in a .env file, it is unset. */
const optionalValue = (schema) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const envSchema = z
  .object({
    // No default: a server that forgot it must not be allowed to run student code.
    NODE_ENV: z.enum(['development', 'test', 'production'], {
      error: 'is required: development, test or production',
    }),
    // Read only to refuse it: '0' turns off certificate checks for every connection.
    NODE_TLS_REJECT_UNAUTHORIZED: z.string().optional(),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
    WORKER_ROLES: rolesSchema,
    REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
    MONGODB_URI: z
      .string()
      .regex(/^mongodb(\+srv)?:\/\//, 'must start with mongodb:// or mongodb+srv://')
      .optional(),

    // jobs role: email delivery
    JOB_PAYLOAD_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, {
        message: 'must be exactly 32 bytes, base64-encoded',
      })
      .optional(),
    APP_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
    // 'none': no email is sent and email jobs wait; everything else runs. Never chosen
    // by itself: an unset value means 'console', which production refuses.
    EMAIL_TRANSPORT: z.enum(['console', 'none']).default('console'),
    EMAIL_FROM: z.string().min(3).default('ProofWork <no-reply@proofwork.local>'),

    // jobs role: how often to recover submissions (expired leases, undelivered jobs)
    SWEEP_INTERVAL_MS: z.coerce.number().int().min(1_000).max(600_000).default(15_000),

    // jobs role: how often to recalculate evidence that is due
    EVIDENCE_INTERVAL_MS: z.coerce.number().int().min(500).max(600_000).default(2_000),

    // execution role: the sandbox VM (npm run sandbox:build prints both). Without
    // them nothing is evaluated.
    SANDBOX_DOCKER_SOCKET: optionalValue(
      z.string().regex(/^\//, 'must be the full path of the sandbox VM’s Docker socket'),
    ),
    // The exact image, by its id: a tag could be moved to something else.
    SANDBOX_IMAGE: optionalValue(
      z.string().regex(/^sha256:[0-9a-f]{64}$/, 'must be an image id: sha256:<64 hex characters>'),
    ),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      const check = (value, problem) => (value ? problem(value) : null);
      const problems = {
        MONGODB_URI: check(env.MONGODB_URI, mongoUriProblem),
        REDIS_URL: check(env.REDIS_URL, redisUrlProblem),
        APP_BASE_URL: check(env.APP_BASE_URL, publicUrlProblem),
        NODE_TLS_REJECT_UNAUTHORIZED:
          env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ? 'must not be 0 in production' : null,
      };
      for (const [name, message] of Object.entries(problems)) {
        if (message) ctx.addIssue({ code: 'custom', path: [name], message });
      }
    }
    if (env.WORKER_ROLES.includes('jobs')) {
      const email = env.EMAIL_TRANSPORT === 'none' ? [] : ['JOB_PAYLOAD_KEY', 'APP_BASE_URL'];
      for (const key of ['REDIS_URL', 'MONGODB_URI', ...email]) {
        if (!env[key])
          ctx.addIssue({ code: 'custom', path: [key], message: 'required for the jobs role' });
      }
    }
    const sandbox = ['SANDBOX_DOCKER_SOCKET', 'SANDBOX_IMAGE'];
    if (env.WORKER_ROLES.includes('execution') && sandbox.some((key) => env[key])) {
      for (const key of [...sandbox, 'REDIS_URL', 'MONGODB_URI']) {
        if (!env[key])
          ctx.addIssue({ code: 'custom', path: [key], message: 'required to evaluate code' });
      }
      // The sandbox has not been reviewed for running strangers' code (P8-1).
      if (env.NODE_ENV === 'production') {
        ctx.addIssue({
          code: 'custom',
          path: ['SANDBOX_IMAGE'],
          message: 'code evaluation is for local development only',
        });
      }
    }
    // The console transport prints emails (including links) to the terminal. A worker
    // without the jobs role handles no email, so the setting doesn't concern it.
    if (
      env.NODE_ENV === 'production' &&
      env.WORKER_ROLES.includes('jobs') &&
      env.EMAIL_TRANSPORT === 'console'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_TRANSPORT'],
        message: 'console transport is for development only',
      });
    }
  });

/** @param {Record<string, string | undefined>} source */
export function parseEnv(source) {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid worker environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return Object.freeze(result.data);
}

/** Load worker/.env (if present) into process.env, then validate. */
export function loadEnv() {
  dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });
  return parseEnv(process.env);
}
