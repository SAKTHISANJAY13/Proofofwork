import { sendSuccess } from '../../lib/response.js';

/** The student is always the session's user. */
export function createInsightsController({ service }) {
  return {
    async overview(req, res) {
      return sendSuccess(res, await service.overview(req.user.id));
    },
    async generate(req, res) {
      return sendSuccess(res, await service.generate(req.user.id, req.valid.body));
    },
    async remove(req, res) {
      await service.remove(req.user.id);
      res.status(204).end();
    },
  };
}
