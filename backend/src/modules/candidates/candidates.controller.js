import { sendSuccess } from '../../lib/response.js';

export function createCandidatesController({ service }) {
  return {
    async search(req, res) {
      const { items, meta } = await service.search(req.valid.query, req.membership.orgId);
      return sendSuccess(res, items, { meta });
    },
    async detail(req, res) {
      const { studentId } = req.valid.params;
      return sendSuccess(res, await service.detail(studentId, req.membership.orgId));
    },
    async skill(req, res) {
      const { studentId, slug } = req.valid.params;
      const { data, meta } = await service.skillDetail(studentId, slug, req.valid.query);
      return sendSuccess(res, data, { meta });
    },
  };
}
