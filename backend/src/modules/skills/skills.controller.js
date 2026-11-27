import { sendSuccess } from '../../lib/response.js';

export function createSkillsController({ service }) {
  return {
    async search(req, res) {
      return sendSuccess(res, await service.search(req.valid.query));
    },
    async categories(_req, res) {
      return sendSuccess(res, await service.categories());
    },
  };
}
