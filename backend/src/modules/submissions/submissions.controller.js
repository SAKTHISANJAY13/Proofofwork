import { sendSuccess } from '../../lib/response.js';

/** The student is always the session's user: no route takes a student id. */
export function createSubmissionsController({ service }) {
  return {
    async create(req, res) {
      const data = await service.create(req.user.id, req.valid.body);
      return sendSuccess(res, data, { status: 202 });
    },
    async retry(req, res) {
      const data = await service.retry(req.user.id, req.valid.params.id);
      return sendSuccess(res, data, { status: 202 });
    },
    async list(req, res) {
      const { items, meta } = await service.history(req.user.id, req.valid.query);
      return sendSuccess(res, items, { meta });
    },
    async detail(req, res) {
      return sendSuccess(res, await service.detail(req.user.id, req.valid.params.id));
    },
    async status(req, res) {
      return sendSuccess(res, await service.status(req.user.id, req.valid.params.id));
    },
    async challengeVersion(req, res) {
      return sendSuccess(res, await service.challengeVersion(req.user.id, req.valid.params.id));
    },
  };
}
