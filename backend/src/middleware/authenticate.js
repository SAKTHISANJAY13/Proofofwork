import { Session, User } from '@proofwork/shared/models';
import { USER_STATUS } from '@proofwork/shared/constants';
import { AppError } from '../lib/AppError.js';
import { COOKIES } from '../lib/cookies.js';
import { verifyAccessToken } from '../lib/jwt.js';

const unauthenticated = () => new AppError('UNAUTHENTICATED', 401, 'Authentication required');

/**
 * Authenticates a request from the pw_at cookie:
 *   1. verify the JWT (signature, issuer, audience, expiry)
 *   2. the session must exist, be unrevoked and within its 30-day absolute expiry
 *   3. the user must exist and be ACTIVE; role comes from the database, not the token
 * Steps 2 and 3 make logout, password changes, suspension and deletion take effect on
 * the very next request instead of when the access token expires.
 */
export function createAuthenticate({ env, clock }) {
  return async function authenticate(req, _res, next) {
    const token = req.cookies?.[COOKIES.ACCESS];
    if (!token) return next(unauthenticated());

    const now = clock.now();
    const result = verifyAccessToken(token, env.JWT_ACCESS_SECRET, now);
    if (!result.ok) {
      return next(
        result.expired
          ? new AppError('TOKEN_EXPIRED', 401, 'Access token expired')
          : unauthenticated(),
      );
    }

    const { userId, sessionId } = result.claims;
    const [session, user] = await Promise.all([
      Session.findById(sessionId).select('userId revokedAt absoluteExpiresAt').lean(),
      User.findById(userId).select('role status emailVerifiedAt').lean(),
    ]);
    if (
      !session ||
      !user ||
      session.revokedAt ||
      session.absoluteExpiresAt <= now ||
      !session.userId.equals(user._id)
    ) {
      return next(unauthenticated());
    }
    if (user.status !== USER_STATUS.ACTIVE) {
      return next(new AppError('ACCOUNT_SUSPENDED', 403, 'This account is suspended'));
    }

    req.user = {
      id: String(user._id),
      role: user.role,
      emailVerified: Boolean(user.emailVerifiedAt),
      sessionId: String(session._id),
    };
    next();
  };
}
