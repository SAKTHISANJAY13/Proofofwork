export const COOKIES = Object.freeze({ ACCESS: 'pw_at', REFRESH: 'pw_rt', CSRF: 'pw_csrf' });

/**
 * Cookie settings (docs/auth-design.md §2).
 *
 * - pw_at (access JWT): HttpOnly, path /api. The JWT inside expires after 15 minutes;
 *   the cookie itself lives as long as the refresh token, so an expired access token is
 *   still present for (a) the clear TOKEN_EXPIRED response the client refreshes on, and
 *   (b) reading the session id that the CSRF token is bound to. An expired JWT
 *   grants nothing.
 * - pw_rt (refresh token): HttpOnly, SameSite=Strict, path /api/auth only.
 * - pw_csrf: readable by JavaScript (double-submit), path /.
 */
export function createCookieHelpers({ secure }) {
  const base = { httpOnly: true, secure, sameSite: 'lax' };
  const accessOpts = { ...base, path: '/api' };
  const refreshOpts = { ...base, sameSite: 'strict', path: '/api/auth' };

  return {
    setSessionCookies(res, { accessToken, refreshToken, refreshExpiresAt, now }) {
      const maxAge = Math.max(0, refreshExpiresAt.getTime() - now.getTime());
      res.cookie(COOKIES.ACCESS, accessToken, { ...accessOpts, maxAge });
      res.cookie(COOKIES.REFRESH, refreshToken, { ...refreshOpts, maxAge });
    },
    clearSessionCookies(res) {
      res.clearCookie(COOKIES.ACCESS, accessOpts);
      res.clearCookie(COOKIES.REFRESH, refreshOpts);
    },
    setCsrfCookie(res, token) {
      res.cookie(COOKIES.CSRF, token, { httpOnly: false, secure, sameSite: 'lax', path: '/' });
    },
  };
}
