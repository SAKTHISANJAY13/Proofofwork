import { Router } from 'express';
import { ROLES } from '@proofwork/shared/constants';
import { requireRole } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { contributionsQuery, noQuery, skillParams } from './evidence.validators.js';

/** Personal data that changes as results arrive: never keep a copy. */
function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

/** /api/evidence: students and their own evidence. Read only. */
export function createEvidenceRouter({ controller: c, authenticate, limits }) {
  const router = Router();
  router.use(noStore, authenticate, requireRole(ROLES.STUDENT), limits.evidenceReadUser);
  router.get('/me', validate({ query: noQuery }), c.summary);
  router.get(
    '/me/skills/:slug',
    validate({ params: skillParams, query: contributionsQuery }),
    c.skill,
  );
  return router;
}
