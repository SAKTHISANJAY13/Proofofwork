import { http } from '../../services/http.js';

const data = async (request) => (await request).data.data;

/** Evidence administration: status and recalculation. No status can be set. */
export const evidenceAdminApi = {
  overview: ({ signal } = {}) => data(http.get('/admin/evidence', { signal })),
  recalculate: () => data(http.post('/admin/evidence/recalculate', {})),
  archiveImpact: (id) =>
    data(http.get(`/admin/evidence/challenges/${encodeURIComponent(id)}/archive-impact`)),
};
