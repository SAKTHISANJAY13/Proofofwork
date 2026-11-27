import { http } from '../../services/http.js';

const data = (res) => res.data.data;

/** Skill taxonomy (API K1, K2). Only active skills are returned. */
export const skillsApi = {
  search: async ({ q, category, kind }, { signal } = {}) => {
    const params = { limit: 50 };
    if (q) params.q = q;
    if (category) params.category = category;
    if (kind) params.kind = kind;
    return data(await http.get('/skills', { params, signal }));
  },
  categories: async ({ signal } = {}) => data(await http.get('/skills/categories', { signal })),
};
