import { safeEqual } from '@proofwork/shared/crypto';
import { AppError } from '../lib/AppError.js';
import { COOKIES } from '../lib/cookies.js';
import { verifyCsrfToken } from '../lib/csrfToken.js';
import { sessionIdFromRequest } from '../lib/sessionContext.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Every state-changing request must send X-CSRF-Token equal to the pw_csrf cookie,
 * and that token's signature must match the caller's current session (or "anon").
 */
export function csrfProtection({ env, clock }) {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const header = req.get('x-csrf-token');
    const cookie = req.cookies?.[COOKIES.CSRF];
    const sessionId = sessionIdFromRequest(req, env, clock);
    const valid =
      header &&
      cookie &&
      safeEqual(header, cookie) &&
      verifyCsrfToken(env.CSRF_SECRET, cookie, sessionId);
    if (!valid) return next(new AppError('CSRF_INVALID', 403, 'Missing or invalid CSRF token'));
    next();
  };
}

/** State-changing requests with a body must be JSON: blocks classic HTML-form CSRF. */
export function requireJsonBody(req, _res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  const hasBody = Number(req.get('content-length') ?? 0) > 0 || req.get('transfer-encoding');
  if (hasBody && !req.is('application/json')) {
    return next(new AppError('UNSUPPORTED_MEDIA_TYPE', 415, 'Request body must be JSON'));
  }
  next();
}
