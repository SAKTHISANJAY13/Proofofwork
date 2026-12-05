import { Router } from 'express';
import { ROLES } from '@proofwork/shared/constants';
import { requireRole, requireVerified } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { generateBody, noQuery } from './insights.validators.js';

/** Personal data that changes as results arrive: never keep a copy. */
function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

/** /api/insights: students and their own guidance. No id is ever accepted. */
export function createInsightsRouter({ controller: c, authenticate, limits }) {
  const router = Router();
  router.use(noStore, authenticate, requireRole(ROLES.STUDENT));
  router.get('/me', limits.insightReadUser, validate({ query: noQuery }), c.overview);
  router.post(
    '/me/analysis',
    requireVerified,
    // These bound what a student can spend, so they fail closed.
    limits.insightHour,
    limits.insightDay,
    validate({ body: generateBody }),
    c.generate,
  );
  router.delete('/me/analysis', validate({ query: noQuery }), c.remove);
  return router;
}
