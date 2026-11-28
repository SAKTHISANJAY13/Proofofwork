import { sendSuccess } from '../../lib/response.js';

export function createMembersController({ service }) {
  return {
    async list(req, res) {
      return sendSuccess(res, await service.list(req.valid.params.orgId));
    },
    async changeRole(req, res) {
      const { orgId, userId } = req.valid.params;
      return sendSuccess(
        res,
        await service.changeRole(req.user.id, orgId, userId, req.valid.body.role),
      );
    },
    async remove(req, res) {
      const { orgId, userId } = req.valid.params;
      await service.remove(req.user.id, orgId, userId);
      res.status(204).end();
    },
  };
}
