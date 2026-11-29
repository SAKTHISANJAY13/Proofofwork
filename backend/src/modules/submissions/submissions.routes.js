import express, { Router } from 'express';
import { ROLES } from '@proofwork/shared/constants';
import { requireRole, requireVerified } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import {
  createSubmissionSchema,
  historyQuery,
  retrySchema,
  submissionParams,
} from './submissions.validators.js';

/**
 * 64 KB of source is at most about 384 KB of JSON, if a client escapes every
 * character.
 */
const SUBMIT_BODY_LIMIT = '400kb';

/** Responses carry source code: never keep a copy. */
function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

/**
 * /api/submissions: students and their own submissions. The larger body parser runs
 * only AFTER the caller is known to be a verified student within the limits (app.js
 * skips the global one for POST on this path).
 */
export function createSubmissionsRouter({ controller: c, authenticate, limits }) {
  const router = Router();
  router.use(noStore, authenticate, requireRole(ROLES.STUDENT));

  // Submitting and retrying share both limits, which refuse if Redis is down (S6).
  const submitting = [requireVerified, limits.submitMinute, limits.submitDay];
  const params = validate({ params: submissionParams });
  const read = limits.submissionReadUser;

  router.post(
    '/',
    submitting,
    express.json({ limit: SUBMIT_BODY_LIMIT }),
    validate({ body: createSubmissionSchema }),
    c.create,
  );
  router.get('/', read, validate({ query: historyQuery }), c.list);
  router.get('/:id', read, params, c.detail);
  router.get('/:id/status', read, params, c.status);
  router.get('/:id/challenge', read, params, c.challengeVersion);
  router.post(
    '/:id/retry',
    submitting,
    validate({ params: submissionParams, body: retrySchema }),
    c.retry,
  );
  return router;
}
