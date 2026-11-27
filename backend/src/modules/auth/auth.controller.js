import { COOKIES } from '../../lib/cookies.js';
import { createCsrfToken } from '../../lib/csrfToken.js';
import { sendSuccess } from '../../lib/response.js';
import { sessionIdFromRequest } from '../../lib/sessionContext.js';

const requestMeta = (req) => ({ userAgent: req.get('user-agent'), ip: req.ip });

/** HTTP layer for auth: reads validated input, calls the service, sets cookies. */
export function createAuthController({ service, env, clock, cookies }) {
  /** Issue a CSRF token bound to the given session (or anonymous). */
  const rotateCsrf = (res, sessionId) => {
    const token = createCsrfToken(env.CSRF_SECRET, sessionId);
    cookies.setCsrfCookie(res, token);
    return token;
  };

  const setSession = (res, issued) => {
    cookies.setSessionCookies(res, { ...issued, now: clock.now() });
  };

  return {
    csrf(req, res) {
      const csrfToken = rotateCsrf(res, sessionIdFromRequest(req, env, clock));
      return sendSuccess(res, { csrfToken });
    },

    async register(req, res) {
      await service.register(req.valid.body);
      return sendSuccess(res, { message: 'Check your email to continue.' }, { status: 202 });
    },

    async verifyEmail(req, res) {
      await service.verifyEmail(req.valid.body);
      res.status(204).end();
    },

    async resendVerification(req, res) {
      await service.resendVerification(req.user.id);
      res.status(204).end();
    },

    async login(req, res) {
      const { user, sessionId, ...issued } = await service.login(req.valid.body, requestMeta(req));
      setSession(res, issued);
      rotateCsrf(res, sessionId);
      return sendSuccess(res, { user });
    },

    async refresh(req, res) {
      try {
        const issued = await service.refresh(req.cookies?.[COOKIES.REFRESH]);
        setSession(res, issued);
        res.status(204).end();
      } catch (err) {
        // The session is over for this browser: clear it and hand out an anonymous
        // CSRF token, so the next request (e.g. signing in again) isn't rejected.
        cookies.clearSessionCookies(res);
        rotateCsrf(res, null);
        throw err;
      }
    },

    async logout(req, res) {
      await service.logout({
        sessionId: sessionIdFromRequest(req, env, clock),
        refreshToken: req.cookies?.[COOKIES.REFRESH],
      });
      cookies.clearSessionCookies(res);
      rotateCsrf(res, null);
      res.status(204).end();
    },

    async me(req, res) {
      return sendSuccess(res, await service.me(req.user.id));
    },

    async forgotPassword(req, res) {
      await service.forgotPassword(req.valid.body);
      res.status(204).end();
    },

    async resetPassword(req, res) {
      await service.resetPassword(req.valid.body);
      res.status(204).end();
    },

    async changePassword(req, res) {
      const { user, sessionId, ...issued } = await service.changePassword(
        req.user.id,
        req.valid.body,
        requestMeta(req),
      );
      setSession(res, issued);
      rotateCsrf(res, sessionId);
      return sendSuccess(res, { user });
    },
  };
}
