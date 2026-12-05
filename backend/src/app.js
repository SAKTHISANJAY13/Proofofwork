import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { safeError } from '@proofwork/shared/logging';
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
import { createSkillsService } from './modules/skills/skills.service.js';
import { createSkillsController } from './modules/skills/skills.controller.js';
import { createSkillsRouter } from './modules/skills/skills.routes.js';
import { createStudentsService } from './modules/students/students.service.js';
import { createStudentsController } from './modules/students/students.controller.js';
import { createPublicRouter, createStudentsRouter } from './modules/students/students.routes.js';
import { maskSensitiveUrl, PUBLIC_TOKEN_HEADER } from './modules/students/publicLink.js';
import { createOrganizationsService } from './modules/organizations/organizations.service.js';
import { createOrganizationsController } from './modules/organizations/organizations.controller.js';
import { createReviewService } from './modules/organizations/review.service.js';
import { createReviewController } from './modules/organizations/review.controller.js';
import { createMembersService } from './modules/organizations/members.service.js';
import { createMembersController } from './modules/organizations/members.controller.js';
import { createInvitesService } from './modules/organizations/invites.service.js';
import { createInvitesController } from './modules/organizations/invites.controller.js';
import {
  createInvitesRouter,
  createOrganizationsRouter,
  createReviewRouter,
} from './modules/organizations/organizations.routes.js';
import { createAdminChallengeQueries } from './modules/challenges/adminQueries.service.js';
import { createChallengeAuthoring } from './modules/challenges/authoring.service.js';
import { createChallengeLifecycle } from './modules/challenges/lifecycle.service.js';
import { createAdminChallengesController } from './modules/challenges/admin.controller.js';
import { createStudentChallengeQueries } from './modules/challenges/studentQueries.service.js';
import { createChallengesController } from './modules/challenges/challenges.controller.js';
import { createChallengeValidationRequests } from './modules/challenges/validation.service.js';
import {
  createAdminChallengesRouter,
  createChallengesRouter,
} from './modules/challenges/challenges.routes.js';
import { createSubmissionsService } from './modules/submissions/submissions.service.js';
import { createSubmissionsController } from './modules/submissions/submissions.controller.js';
import { createSubmissionsRouter } from './modules/submissions/submissions.routes.js';
import { createEvidenceService } from './modules/evidence/evidence.service.js';
import { createEvidenceController } from './modules/evidence/evidence.controller.js';
import { createEvidenceRouter } from './modules/evidence/evidence.routes.js';
import { createEvidenceAdmin } from './modules/evidence/admin.service.js';
import { createEvidenceRebuild } from './modules/evidence/rebuild.service.js';
import { createEvidenceAdminController } from './modules/evidence/admin.controller.js';
import { createEvidenceAdminRouter } from './modules/evidence/admin.routes.js';
import { createInsightsService } from './modules/insights/insights.service.js';
import { createInsightsController } from './modules/insights/insights.controller.js';
import { createInsightsRouter } from './modules/insights/insights.routes.js';
import { createCandidatesService } from './modules/candidates/candidates.service.js';
import { createCandidatesController } from './modules/candidates/candidates.controller.js';
import { createCandidatesRouter } from './modules/candidates/candidates.routes.js';
import { createNotesService } from './modules/candidates/notes.service.js';
import { createShortlistController } from './modules/candidates/shortlist.controller.js';
import { createShortlistRouter } from './modules/candidates/shortlist.routes.js';
import { createShortlistService } from './modules/candidates/shortlist.service.js';
import { createAdminController } from './modules/admin/admin.controller.js';
import { createAdminRouters } from './modules/admin/admin.routes.js';
import { createAuditQueries } from './modules/admin/audit.service.js';
import { createAdminOverview } from './modules/admin/overview.service.js';
import { createOperationsService } from './modules/admin/operations.service.js';
import { createAdminUsers } from './modules/admin/users.service.js';

/** Routes under this path parse their own, larger bodies, after authorization. */
const ADMIN_CHALLENGES = '/api/admin/challenges';
/** Submitting parses its own body too, after authorization and rate limits. */
const SUBMISSIONS = '/api/submissions';
/** An administrator's user search is a name or an email address: not for the logs. */
const maskUserSearch = (url) =>
  typeof url === 'string' ? url.replace(/^(\/api\/admin\/users\/?\?).*$/i, '$1[redacted]') : url;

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
 * @param {{ deliver: (submissionId: string) => Promise<void> }} deps.submissionQueue
 * @param {{ request: (challengeVersionId: string) => Promise<void> }} deps.validationQueue
 * @param {{ workers: () => Promise<object[]>, queues: () => Promise<object> }}
 *   deps.operations what the admin operations page reads from Redis
 * @param {import('ioredis').Redis | null} [deps.rateLimitRedis] null → in-memory store
 * @param {{ now: () => Date }} [deps.clock]
 * @param {object} [deps.deletionSteps] override (tests only)
 * @param {{ name: string, model: string, generate: Function } | null}
 *   [deps.aiProvider] null → no AI explanations
 */
export function createApp({
  env,
  logger,
  health,
  emailQueue,
  submissionQueue,
  validationQueue,
  operations,
  rateLimitRedis = null,
  clock = systemClock,
  deletionSteps,
  aiProvider = null,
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
      // Public-profile tokens are secrets: never write them to logs.
      // Applies to every log line pino-http writes for a request: "request completed",
      // "request errored" and 4xx/5xx. Express route params are masked too.
      serializers: {
        err: safeError,
        req(req) {
          const url = maskUserSearch(maskSensitiveUrl(req.url));
          if (url !== req.url) req.query = {};
          req.url = url;
          // Copy before editing: this object is the live request's headers.
          if (req.headers?.[PUBLIC_TOKEN_HEADER]) {
            req.headers = { ...req.headers, [PUBLIC_TOKEN_HEADER]: '[redacted]' };
          }
          return req;
        },
      },
    }),
  );

  // Security headers (also removes X-Powered-By). This API serves JSON only.
  // no-referrer: pages never leak URLs (e.g. reset links) to other sites.
  app.use(helmet({ referrerPolicy: { policy: 'no-referrer' } }));

  // Exactly one allowed browser origin, with credentials (cookies).
  app.use(
    cors({
      origin: env.FRONTEND_URL,
      credentials: true,
      exposedHeaders: ['X-Email-Delivery'],
    }),
  );

  // Nothing this API answers may be kept by a browser or proxy: it is personal, or
  // tied to a session. Set first, so errors and unknown routes carry it too.
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // On every answer alike, so it says nothing about any account. Statuses and
    // bodies are unchanged (api-contracts §1).
    if (env.EMAIL_DELIVERY === 'disabled') res.set('X-Email-Delivery', 'unavailable');
    next();
  });

  const jsonBody = express.json({ limit: '100kb' });
  app.use((req, res, next) => {
    // Case-sensitive on purpose: any other spelling gets the small limit here.
    const ownParser =
      req.path === ADMIN_CHALLENGES ||
      req.path.startsWith(`${ADMIN_CHALLENGES}/`) ||
      (req.method === 'POST' && (req.path === SUBMISSIONS || req.path === `${SUBMISSIONS}/`));
    return ownParser ? next() : jsonBody(req, res, next);
  });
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

  app.use(
    '/api/skills',
    createSkillsRouter({
      controller: createSkillsController({ service: createSkillsService() }),
      authenticate,
    }),
  );

  const studentsController = createStudentsController({
    service: createStudentsService({ clock }),
  });
  app.use('/api/students', createStudentsRouter({ controller: studentsController, authenticate }));
  app.use('/api/public', createPublicRouter({ controller: studentsController, limits }));

  const invitesController = createInvitesController({
    service: createInvitesService({ env, logger, clock, emailQueue }),
  });
  app.use(
    '/api/organizations',
    createOrganizationsRouter({
      organizations: createOrganizationsController({
        service: createOrganizationsService({ clock }),
      }),
      members: createMembersController({ service: createMembersService({ clock }) }),
      invites: invitesController,
      authenticate,
      limits,
    }),
  );
  app.use(
    '/api/invites',
    createInvitesRouter({ invites: invitesController, authenticate, limits }),
  );
  app.use(
    '/api/admin/organizations',
    createReviewRouter({
      controller: createReviewController({
        service: createReviewService({ env, logger, clock, emailQueue }),
      }),
      authenticate,
    }),
  );

  app.use(
    '/api/challenges',
    createChallengesRouter({
      controller: createChallengesController({
        service: createStudentChallengeQueries({ env }),
      }),
      authenticate,
      limits,
    }),
  );
  app.use(
    SUBMISSIONS,
    createSubmissionsRouter({
      controller: createSubmissionsController({
        service: createSubmissionsService({ env, logger, clock, submissionQueue }),
      }),
      authenticate,
      limits,
    }),
  );
  app.use(
    '/api/evidence',
    createEvidenceRouter({
      controller: createEvidenceController({ service: createEvidenceService({ env, clock }) }),
      authenticate,
      limits,
    }),
  );
  app.use(
    '/api/insights',
    createInsightsRouter({
      controller: createInsightsController({
        service: createInsightsService({ env, logger, clock, provider: aiProvider }),
      }),
      authenticate,
      limits,
    }),
  );
  app.use(
    '/api/admin/evidence',
    createEvidenceAdminRouter({
      controller: createEvidenceAdminController({
        queries: createEvidenceAdmin(),
        rebuild: createEvidenceRebuild({ clock }),
      }),
      authenticate,
      limits,
    }),
  );
  const shortlistService = createShortlistService({ env, clock });
  app.use(
    '/api/candidates',
    createCandidatesRouter({
      controller: createCandidatesController({
        service: createCandidatesService({ env, clock, shortlist: shortlistService }),
      }),
      authenticate,
      limits,
    }),
  );
  app.use(
    '/api/organizations/:orgId',
    createShortlistRouter({
      controller: createShortlistController({
        shortlist: shortlistService,
        notes: createNotesService({ clock }),
      }),
      authenticate,
      limits,
    }),
  );
  app.use(
    ADMIN_CHALLENGES,
    createAdminChallengesRouter({
      controller: createAdminChallengesController({
        queries: createAdminChallengeQueries({ env }),
        authoring: createChallengeAuthoring({ clock }),
        lifecycle: createChallengeLifecycle({ clock }),
        validation: createChallengeValidationRequests({ logger, clock, validationQueue }),
      }),
      authenticate,
    }),
  );

  const adminRouters = createAdminRouters({
    controller: createAdminController({
      users: createAdminUsers({ env, clock, auth: authService }),
      overview: createAdminOverview(),
      audit: createAuditQueries({ env }),
      operations: createOperationsService({ clock, health, probe: operations }),
    }),
    authenticate,
    limits,
  });
  app.use('/api/admin/stats', adminRouters.stats);
  app.use('/api/admin/skills', adminRouters.skills);
  app.use('/api/admin/users', adminRouters.users);
  app.use('/api/admin/audit-logs', adminRouters.audit);
  app.use('/api/admin/operations', adminRouters.operations);

  app.use(notFound);
  app.use(errorHandler(logger));

  return app;
}
