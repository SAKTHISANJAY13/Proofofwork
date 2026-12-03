import { sendSuccess } from '../../lib/response.js';

export function createCandidatesController({ service }) {
  return {
    async search(req, res) {
      const { items, meta } = await service.search(req.valid.query);
      return sendSuccess(res, items, { meta });
    },
    async detail(req, res) {
      return sendSuccess(res, await service.detail(req.valid.params.studentId));
    },
    async skill(req, res) {
      const { studentId, slug } = req.valid.params;
      const { data, meta } = await service.skillDetail(studentId, slug, req.valid.query);
      return sendSuccess(res, data, { meta });
    },
  };
}
