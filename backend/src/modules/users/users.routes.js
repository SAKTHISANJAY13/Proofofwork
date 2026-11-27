import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { deleteAccountSchema } from './users.validators.js';

/** /api/users */
export function createUsersRouter({ controller, authenticate, limits }) {
  const router = Router();
  router.delete(
    '/me',
    authenticate,
    limits.sensitiveUser,
    validate({ body: deleteAccountSchema }),
    controller.deleteMe,
  );
  return router;
}
