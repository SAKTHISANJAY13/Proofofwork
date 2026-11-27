import { AppError } from '../lib/AppError.js';

/** Route-level role check. Must run after authenticate. */
export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(new AppError('UNAUTHENTICATED', 401, 'Authentication required'));
    if (!roles.includes(req.user.role)) {
      return next(new AppError('FORBIDDEN', 403, 'You do not have permission to do this'));
    }
    next();
  };
}

/** Requires a verified email (S3): used for submitting code and searching candidates. */
export function requireVerified(req, _res, next) {
  if (!req.user) return next(new AppError('UNAUTHENTICATED', 401, 'Authentication required'));
  if (!req.user.emailVerified) {
    return next(new AppError('EMAIL_NOT_VERIFIED', 403, 'Please verify your email address first'));
  }
  next();
}
