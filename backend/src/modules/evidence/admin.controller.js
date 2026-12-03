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
    /** Only marks students as due; the worker calculates. Nothing here sets a status. */
    async recalculate(req, res) {
      const result = await rebuild.request(
        { id: req.user.id, role: ROLES.ADMIN },
        { studentId: req.valid.body.studentId },
      );
      if (!result) throw new AppError('NOT_FOUND', 404, 'No results for that student.');
      return sendSuccess(res, result, { status: 202 });
    },
  };
}
