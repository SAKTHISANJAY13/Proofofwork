import { COOKIES } from './cookies.js';
import { verifyAccessToken } from './jwt.js';

/**
 * Session id from the access cookie, accepting an expired (but correctly signed) JWT.
 * Used only to bind/verify CSRF tokens and to find the session on logout; it never
 * authenticates a request (that's middleware/authenticate.js).
 */
export function sessionIdFromRequest(req, env, clock) {
  const token = req.cookies?.[COOKIES.ACCESS];
  if (!token) return null;
  const result = verifyAccessToken(token, env.JWT_ACCESS_SECRET, clock.now(), {
    ignoreExpiration: true,
  });
  return result.ok ? result.claims.sessionId : null;
}
