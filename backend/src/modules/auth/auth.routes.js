import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  tokenSchema,
} from './auth.validators.js';

/** /api/auth: rate limit (by IP) → validate → rate limit (by email/user) → handler. */
export function createAuthRouter({ controller: c, authenticate, limits }) {
  const router = Router();
  router.get('/csrf', c.csrf);
  router.post(
    '/register',
    limits.registerIp,
    validate({ body: registerSchema }),
    limits.registerEmail,
    c.register,
  );
  router.post('/verify-email', validate({ body: tokenSchema }), c.verifyEmail);
  router.post('/verify-email/resend', authenticate, limits.resendUser, c.resendVerification);
  router.post(
    '/login',
    limits.loginIp,
    validate({ body: loginSchema }),
    limits.loginIpEmail,
    c.login,
  );
  router.post('/refresh', c.refresh);
  router.post('/logout', c.logout);
  router.get('/me', authenticate, c.me);
  router.post(
    '/forgot-password',
    limits.forgotIp,
    validate({ body: forgotPasswordSchema }),
    limits.forgotEmail,
    c.forgotPassword,
  );
  router.post('/reset-password', validate({ body: resetPasswordSchema }), c.resetPassword);
  router.post(
    '/change-password',
    authenticate,
    limits.sensitiveUser,
    validate({ body: changePasswordSchema }),
    c.changePassword,
  );
  return router;
}
