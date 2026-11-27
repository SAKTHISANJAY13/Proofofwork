import jwt from 'jsonwebtoken';
import { AUTH_LIFETIMES } from '@proofwork/shared/constants';

const ISSUER = 'proofwork-api';
const AUDIENCE = 'proofwork-web';
const ALGORITHM = 'HS256';

/** Short-lived access token: { sub: userId, sid: sessionId, role }, 15 minutes. */
export function signAccessToken({ userId, sessionId, role }, secret, now) {
  return jwt.sign({ sid: sessionId, role, iat: Math.floor(now.getTime() / 1000) }, secret, {
    algorithm: ALGORITHM,
    subject: userId,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: AUTH_LIFETIMES.ACCESS_TOKEN_MS / 1000,
  });
}

/**
 * Verify signature, algorithm (pinned to HS256, which also rejects "alg: none"),
 * issuer, audience and expiry against the injected clock.
 * `ignoreExpiration` is used only to read the session id for CSRF binding and logout.
 *
 * @returns {{ ok: true, claims: { userId, sessionId, role } } | { ok: false, expired: boolean }}
 */
export function verifyAccessToken(token, secret, now, { ignoreExpiration = false } = {}) {
  try {
    const payload = jwt.verify(token, secret, {
      algorithms: [ALGORITHM],
      issuer: ISSUER,
      audience: AUDIENCE,
      clockTimestamp: Math.floor(now.getTime() / 1000),
      ignoreExpiration,
    });
    return {
      ok: true,
      claims: { userId: payload.sub, sessionId: payload.sid, role: payload.role },
    };
  } catch (err) {
    return { ok: false, expired: err.name === 'TokenExpiredError' };
  }
}
