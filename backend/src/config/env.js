import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const secret = () => z.string().min(32, 'must be at least 32 characters');
const base64Key32 = () =>
  z.string().refine((v) => Buffer.from(v, 'base64').length === 32, {
    message: 'must be exactly 32 bytes, base64-encoded',
  });

/**
 * Environment schema for the API. Every variable the API reads is declared here,
 * so a missing or malformed value stops startup with a clear message instead of
 * failing later in some unrelated request.
 */
const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    FRONTEND_URL: z.url({ protocol: /^https?$/ }),
    MONGODB_URI: z
      .string()
      .regex(/^mongodb(\+srv)?:\/\//, 'must start with mongodb:// or mongodb+srv://'),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),

    // Auth secrets (Phase 3). Separate keys so each can be rotated independently.
    JWT_ACCESS_SECRET: secret(),
    CSRF_SECRET: secret(),
    TOKEN_HMAC_SECRET: secret(),
    JOB_PAYLOAD_KEY: base64Key32(),

    COOKIE_SECURE: z.stringbool().default(false),
    // Number of reverse proxies in front of the API (0 locally). Controls req.ip.
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'must be true in production',
      });
    }
    const secrets = ['JWT_ACCESS_SECRET', 'CSRF_SECRET', 'TOKEN_HMAC_SECRET'];
    if (new Set(secrets.map((k) => env[k])).size !== secrets.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_ACCESS_SECRET'],
        message: 'auth secrets must all be different',
      });
    }
  });

/**
 * Parse and validate an environment object. Pure: takes the source explicitly so it
 * can be unit-tested without touching process.env.
 * @param {Record<string, string | undefined>} source
 */
export function parseEnv(source) {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    // prettifyError lists each failing variable by name; it never prints the values.
    throw new Error(`Invalid API environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return Object.freeze(result.data);
}

/** Load backend/.env (if present) into process.env, then validate. */
export function loadEnv() {
  dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });
  return parseEnv(process.env);
}
