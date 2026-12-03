import { Router } from 'express';
import { ROLES } from '@proofwork/shared/constants';
import { requireRole, requireVerified } from '../../middleware/authorize.js';
import { requireActiveOrg } from '../../middleware/organization.js';
import { validate } from '../../middleware/validate.js';
import {
  candidateParams,
  candidateSkillParams,
  noQuery,
  pageQuery,
  searchQuery,
} from './candidates.validators.js';

/** Other people's data, and visibility can change at any moment: never keep a copy. */
function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

/** /api/candidates: verified employers of an ACTIVE organization. Read only. */
export function createCandidatesRouter({ controller: c, authenticate, limits }) {
  const router = Router();
  router.use(
    noStore,
    authenticate,
    requireRole(ROLES.EMPLOYER),
    requireVerified,
    requireActiveOrg,
    limits.candidateReadUser,
  );
  router.get('/', validate({ query: searchQuery }), c.search);
  router.get('/:studentId', validate({ params: candidateParams, query: noQuery }), c.detail);
  router.get(
    '/:studentId/skills/:slug',
    validate({ params: candidateSkillParams, query: pageQuery }),
    c.skill,
  );
  return router;
}
