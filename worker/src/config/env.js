import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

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

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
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
    EMAIL_TRANSPORT: z.enum(['console']).default('console'),
    EMAIL_FROM: z.string().min(3).default('ProofWork <no-reply@proofwork.local>'),

    // jobs role: how often to recover submissions (expired leases, undelivered jobs)
    SWEEP_INTERVAL_MS: z.coerce.number().int().min(1_000).max(600_000).default(15_000),
  })
  .superRefine((env, ctx) => {
    if (env.WORKER_ROLES.includes('jobs')) {
      for (const key of ['REDIS_URL', 'MONGODB_URI', 'JOB_PAYLOAD_KEY', 'APP_BASE_URL']) {
        if (!env[key])
          ctx.addIssue({ code: 'custom', path: [key], message: 'required for the jobs role' });
      }
    }
    // The console transport prints emails (including links) to the terminal.
    if (env.NODE_ENV === 'production' && env.EMAIL_TRANSPORT === 'console') {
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
