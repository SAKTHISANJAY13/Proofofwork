import { http } from '../../services/http.js';

/** The signed-in student's own evidence. Read only: statuses come from the server. */
export const evidenceApi = {
  summary: async ({ signal } = {}) => (await http.get('/evidence/me', { signal })).data.data,
  /** One skill, with a page of the work behind it. */
  skill: async (slug, { cursor } = {}, { signal } = {}) => {
    const res = await http.get(`/evidence/me/skills/${encodeURIComponent(slug)}`, {
      params: cursor ? { cursor } : {},
      signal,
    });
    return { ...res.data.data, nextCursor: res.data.meta.nextCursor };
  },
};
