import { Router } from 'express';
import { z } from 'zod';
import { ROLES } from '@proofwork/shared/constants';
import { requireRole } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { objectIdString } from '../../lib/schemas.js';
import { noQuery } from './evidence.validators.js';

const recalculateBody = z.strictObject({
  studentId: objectIdString('Invalid student id.').optional(),
});
const challengeParams = z.strictObject({ id: objectIdString('Invalid challenge id.') });

/** /api/admin/evidence: ADMIN only. */
export function createEvidenceAdminRouter({ controller: c, authenticate, limits }) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(authenticate, requireRole(ROLES.ADMIN));
  router.get('/', validate({ query: noQuery }), c.overview);
  router.get(
    '/challenges/:id/archive-impact',
    validate({ params: challengeParams, query: noQuery }),
    c.archiveImpact,
  );
  router.post(
    '/recalculate',
    limits.adminWriteUser,
    validate({ body: recalculateBody }),
    c.recalculate,
  );
  return router;
}
