import { Router } from 'express';
import { ROLES } from '@proofwork/shared/constants';
import { requireRole } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import {
  claimSkillSchema,
  skillIdParams,
  updateProfileSchema,
  updateVisibilitySchema,
} from './students.validators.js';

/**
 * /api/students/me/*: the signed-in STUDENT's own data. There is deliberately no
 * route taking a user id: the student is always req.user.id from the session.
 */
export function createStudentsRouter({ controller, authenticate }) {
  const router = Router();
  router.use(authenticate, requireRole(ROLES.STUDENT));
  router.get('/me/profile', controller.getProfile);
  router.patch('/me/profile', validate({ body: updateProfileSchema }), controller.updateProfile);
  router.patch(
    '/me/visibility',
    validate({ body: updateVisibilitySchema }),
    controller.updateVisibility,
  );
  router.post('/me/public-link', controller.createPublicLink);
  router.delete('/me/public-link', controller.revokePublicLink);
  router.get('/me/skills', controller.listClaims);
  router.post('/me/skills', validate({ body: claimSkillSchema }), controller.claimSkill);
  router.delete(
    '/me/skills/:skillId',
    validate({ params: skillIdParams }),
    controller.unclaimSkill,
  );
  return router;
}

// Visibility can be revoked at any moment: never cache, never index (P4-8).
// Set before the rate limiter so 404 and 429 responses carry them too.
function noStoreNoIndex(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
}

/** /api/public: no sign-in. Rate limited per IP (fails open: it's read-only). */
export function createPublicRouter({ controller, limits }) {
  const router = Router();
  router.get('/profile', noStoreNoIndex, limits.publicProfileIp, controller.getPublicProfile);
  return router;
}
