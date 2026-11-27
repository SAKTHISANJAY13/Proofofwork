import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { requestId } from './middleware/requestId.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import { csrfProtection, requireJsonBody } from './middleware/csrf.js';
import { createAuthenticate } from './middleware/authenticate.js';
import { createAuthRateLimiters } from './middleware/rateLimit.js';
import { createCookieHelpers } from './lib/cookies.js';
import { systemClock } from './lib/clock.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { createAuthController } from './modules/auth/auth.controller.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createAccountDeletionService } from './modules/users/accountDeletion.service.js';
import { createUsersController } from './modules/users/users.controller.js';
import { createUsersRouter } from './modules/users/users.routes.js';

/**
 * Build the Express application. It does not listen on a port and does not connect
 * to databases: every external dependency is passed in, so tests can build an app
 * with an in-memory MongoDB, an in-memory rate-limit store, a fake email queue and a
 * controllable clock.
 *
 * @param {object} deps
 * @param {object} deps.env validated environment
 * @param {import('pino').Logger} deps.logger
 * @param {object} deps.health health check functions
 * @param {{ enqueue: Function }} deps.emailQueue
 * @param {import('ioredis').Redis | null} [deps.rateLimitRedis] null → in-memory store
 * @param {{ now: () => Date }} [deps.clock]
 * @param {object} [deps.deletionSteps] override (tests only)
 */
export function createApp({
  env,
  logger,
  health,
  emailQueue,
  rateLimitRedis = null,
  clock = systemClock,
  deletionSteps,
}) {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY ?? 0);

  app.use(requestId());
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.id,
      // Health checks are polled constantly; don't flood the log with them.
      autoLogging: { ignore: (req) => req.url.startsWith('/api/health') },
    }),
  );

  // Security headers (also removes X-Powered-By). This API serves JSON only.
  // no-referrer: pages never leak URLs (e.g. reset links) to other sites.
  app.use(helmet({ referrerPolicy: { policy: 'no-referrer' } }));

  // Exactly one allowed browser origin, with credentials (cookies).
  app.use(cors({ origin: env.FRONTEND_URL, credentials: true }));

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(requireJsonBody);
  app.use(csrfProtection({ env, clock }));

  // ---- Shared building blocks ----
  const cookies = createCookieHelpers({ secure: env.COOKIE_SECURE ?? false });
  const authenticate = createAuthenticate({ env, clock });
  const limits = createAuthRateLimiters({ env, redis: rateLimitRedis, logger });

  // ---- Modules ----
  const authService = createAuthService({ env, logger, clock, emailQueue });
  const deletionService = createAccountDeletionService({ clock, steps: deletionSteps });

  app.use('/api/health', createHealthRouter(health));
  app.use(
    '/api/auth',
    createAuthRouter({
      controller: createAuthController({ service: authService, env, clock, cookies }),
      authenticate,
      limits,
    }),
  );
  app.use(
    '/api/users',
    createUsersRouter({
      controller: createUsersController({ deletionService, cookies, env }),
      authenticate,
      limits,
    }),
  );

  app.use(notFound);
  app.use(errorHandler(logger));

  return app;
}
