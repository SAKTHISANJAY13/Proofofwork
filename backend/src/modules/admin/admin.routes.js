import { Router } from 'express';
import { ROLES } from '@proofwork/shared/constants';
import { requireRole } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import {
  auditListQuery,
  emptyBodySchema,
  noQuerySchema,
  suspendUserSchema,
  userIdParams,
  userListQuery,
} from './admin.validators.js';

const noStore = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

/**
 * One router per resource, so its guards can't touch another module's /api/admin
 * routes. Every one is for administrators only.
 */
function adminRouter(authenticate) {
  const router = Router();
  router.use(noStore, authenticate, requireRole(ROLES.ADMIN));
  return router;
}

export function createAdminRouters({ controller: c, authenticate, limits }) {
  const noQuery = validate({ query: noQuerySchema });
  const params = validate({ params: userIdParams });

  const stats = adminRouter(authenticate);
  stats.get('/', noQuery, c.stats);

  const skills = adminRouter(authenticate);
  skills.get('/', noQuery, c.skills);

  const users = adminRouter(authenticate);
  users.get('/', validate({ query: userListQuery }), c.users);
  users.get('/:id', params, c.user);
  users.post(
    '/:id/suspend',
    limits.adminWriteUser,
    params,
    validate({ body: suspendUserSchema }),
    c.suspendUser,
  );
  users.post(
    '/:id/reactivate',
    limits.adminWriteUser,
    params,
    validate({ body: emptyBodySchema }),
    c.reactivateUser,
  );

  const audit = adminRouter(authenticate);
  audit.get('/', validate({ query: auditListQuery }), c.audit);

  const operations = adminRouter(authenticate);
  operations.get('/', noQuery, c.operations);

  return { stats, skills, users, audit, operations };
}
