import { sendSuccess } from '../../lib/response.js';

export function createReviewController({ service }) {
  /** The admin is always the session's user; the organization comes from the path. */
  const decision = (name) => async (req, res) =>
    sendSuccess(res, await service[name](req.user.id, req.valid.params.id, req.valid.body));

  return {
    async list(req, res) {
      const { items, meta } = await service.list(req.valid.query);
      return sendSuccess(res, items, { meta });
    },
    async detail(req, res) {
      return sendSuccess(res, await service.getDetail(req.valid.params.id));
    },
    approve: decision('approve'),
    reject: decision('reject'),
    suspend: decision('suspend'),
    reactivate: decision('reactivate'),
  };
}
