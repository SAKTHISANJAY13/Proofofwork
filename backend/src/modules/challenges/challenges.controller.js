import { sendSuccess } from '../../lib/response.js';

export function createChallengesController({ service }) {
  return {
    async list(req, res) {
      const { items, meta } = await service.list(req.valid.query);
      return sendSuccess(res, items, { meta });
    },
    async detail(req, res) {
      return sendSuccess(res, await service.page(req.valid.params.slug));
    },
  };
}
