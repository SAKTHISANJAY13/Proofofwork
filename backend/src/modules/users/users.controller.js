import { createCsrfToken } from '../../lib/csrfToken.js';

export function createUsersController({ deletionService, cookies, env }) {
  return {
    async deleteMe(req, res) {
      await deletionService.deleteAccount(req.user.id, req.valid.body);
      cookies.clearSessionCookies(res);
      // The session no longer exists: hand out an anonymous CSRF token so the next
      // request from this browser (e.g. registering again) isn't rejected.
      cookies.setCsrfCookie(res, createCsrfToken(env.CSRF_SECRET, null));
      res.status(204).end();
    },
  };
}
