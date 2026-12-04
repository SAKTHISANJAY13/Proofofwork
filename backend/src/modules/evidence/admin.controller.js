import { ROLES } from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import { sendSuccess } from '../../lib/response.js';

export function createEvidenceAdminController({ queries, rebuild }) {
  return {
    async overview(_req, res) {
      return sendSuccess(res, await queries.overview());
    },
    async archiveImpact(req, res) {
      return sendSuccess(res, await queries.archiveImpact(req.valid.params.id));
    },
    /**
     * Only marks students as due; the worker calculates. Nothing here sets a status.
     * One student is marked now; everyone is left to the worker.
     */
    async recalculate(req, res) {
      const actor = { id: req.user.id, role: ROLES.ADMIN };
      const { studentId } = req.valid.body;
      const result = studentId
        ? await rebuild.request(actor, { studentId })
        : { rebuild: await rebuild.requestAll(actor) };
      if (!result) throw new AppError('NOT_FOUND', 404, 'No results for that student.');
      return sendSuccess(res, result, { status: 202 });
    },
  };
}
