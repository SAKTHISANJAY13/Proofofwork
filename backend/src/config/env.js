import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';
import { mongoUriProblem, publicUrlProblem, redisUrlProblem } from '@proofwork/shared/config';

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
    // No default: a server that forgot it must not run with development's allowances.
    NODE_ENV: z.enum(['development', 'test', 'production'], {
      error: 'is required: development, test or production',
    }),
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

    // Whether email can be delivered, so the app can say when it can't. It must agree
    // with the worker's EMAIL_TRANSPORT. Unset in production means disabled: no
    // production transport exists.
    EMAIL_DELIVERY: z.enum(['enabled', 'disabled']).optional(),

    // AI skill guidance (Phase 14). Off by default: nothing needs a paid account.
    AI_INSIGHTS_ENABLED: z.stringbool().default(false),
    ANTHROPIC_API_KEY: z.preprocess((v) => v || undefined, z.string().min(20).optional()),
    AI_MODEL: z.string().min(1).max(100).default('claude-haiku-5-5'),
    AI_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(30_000),
    // Provider calls per UTC day, for the whole platform.
    AI_DAILY_CALL_LIMIT: z.coerce.number().int().min(1).max(100_000).default(100),
    // Read only to refuse it (below). Kept as set-or-not, so the value goes nowhere.
    ANTHROPIC_CUSTOM_HEADERS: z.preprocess((v) => Boolean(v?.trim()), z.boolean()),
    // Read only to refuse it: '0' turns off certificate checks for every connection.
    NODE_TLS_REJECT_UNAUTHORIZED: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.AI_INSIGHTS_ENABLED && !env.ANTHROPIC_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_API_KEY'],
        message: 'is required when AI_INSIGHTS_ENABLED is true',
      });
    }
    // The SDK adds these headers after its own, so they could replace the key.
    if (env.AI_INSIGHTS_ENABLED && env.ANTHROPIC_CUSTOM_HEADERS) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_CUSTOM_HEADERS'],
        message: 'must not be set when AI_INSIGHTS_ENABLED is true',
      });
    }
    if (env.NODE_ENV === 'production') {
      const problems = {
        COOKIE_SECURE: env.COOKIE_SECURE ? null : 'must be true in production',
        // The API itself speaks http: HTTPS ends at a proxy, which must be counted.
        TRUST_PROXY:
          env.TRUST_PROXY > 0 ? null : 'must be the number of proxies in front of the API',
        FRONTEND_URL: publicUrlProblem(env.FRONTEND_URL),
        MONGODB_URI: mongoUriProblem(env.MONGODB_URI),
        REDIS_URL: redisUrlProblem(env.REDIS_URL),
        NODE_TLS_REJECT_UNAUTHORIZED:
          env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ? 'must not be 0 in production' : null,
      };
      for (const [name, message] of Object.entries(problems)) {
        if (message) ctx.addIssue({ code: 'custom', path: [name], message });
      }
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
  const { data } = result;
  data.EMAIL_DELIVERY ??= data.NODE_ENV === 'production' ? 'disabled' : 'enabled';
  return Object.freeze(data);
}

/** Load backend/.env (if present) into process.env, then validate. */
export function loadEnv() {
  dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });
  return parseEnv(process.env);
}
