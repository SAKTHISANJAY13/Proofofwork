import { sendSuccess } from '../../lib/response.js';

export function createInvitesController({ service }) {
  return {
    async list(req, res) {
      return sendSuccess(res, await service.list(req.valid.params.orgId));
    },
    async create(req, res) {
      return sendSuccess(
        res,
        await service.create(req.user.id, req.valid.params.orgId, req.valid.body),
        { status: 201 },
      );
    },
    async revoke(req, res) {
      const { orgId, inviteId } = req.valid.params;
      await service.revoke(req.user.id, orgId, inviteId);
      res.status(204).end();
    },
    async preview(req, res) {
      return sendSuccess(res, await service.preview(req.valid.body.token));
    },
    async accept(req, res) {
      return sendSuccess(res, await service.accept(req.user.id, req.valid.body.token));
    },
  };
}
