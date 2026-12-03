import { sendSuccess } from '../../lib/response.js';

/** The student is always the session's user: no route takes a student id. */
export function createEvidenceController({ service }) {
  return {
    async summary(req, res) {
      return sendSuccess(res, await service.summary(req.user.id));
    },
    async skill(req, res) {
      const { data, meta } = await service.skillDetail(
        req.user.id,
        req.valid.params.slug,
        req.valid.query,
      );
      return sendSuccess(res, data, { meta });
    },
  };
}
