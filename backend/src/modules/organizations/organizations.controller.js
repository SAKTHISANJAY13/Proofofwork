import { sendSuccess } from '../../lib/response.js';

export function createOrganizationsController({ service }) {
  return {
    async getMine(req, res) {
      return sendSuccess(res, await service.getMine(req.user.id));
    },
    async create(req, res) {
      return sendSuccess(res, await service.create(req.user.id, req.valid.body), { status: 201 });
    },
    async update(req, res) {
      return sendSuccess(
        res,
        await service.update(req.user.id, req.valid.params.orgId, req.valid.body),
      );
    },
    async resubmit(req, res) {
      return sendSuccess(res, await service.resubmit(req.user.id, req.valid.params.orgId));
    },
  };
}
