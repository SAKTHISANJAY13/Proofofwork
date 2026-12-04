import { sendSuccess } from '../../lib/response.js';

/** The administrator is always the session's user; the account acted on comes from the path. */
export function createAdminController({ users, overview, audit, operations }) {
  const list = (service) => async (req, res) => {
    const { items, meta } = await service.list(req.valid.query);
    return sendSuccess(res, items, { meta });
  };

  return {
    async stats(_req, res) {
      return sendSuccess(res, await overview.stats());
    },
    async operations(_req, res) {
      return sendSuccess(res, await operations.snapshot());
    },
    async skills(_req, res) {
      return sendSuccess(res, await overview.skills());
    },
    users: list(users),
    async user(req, res) {
      return sendSuccess(res, await users.detail(req.valid.params.id));
    },
    async suspendUser(req, res) {
      const { id } = req.valid.params;
      return sendSuccess(res, await users.suspend(req.user.id, id, req.valid.body));
    },
    async reactivateUser(req, res) {
      return sendSuccess(res, await users.reactivate(req.user.id, req.valid.params.id));
    },
    audit: list(audit),
  };
}
