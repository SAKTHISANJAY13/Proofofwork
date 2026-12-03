import { http } from '../../services/http.js';

const REPEATED = { indexes: null }; // skill=a&skill=b
const path = (id, rest = '') => `/candidates/${encodeURIComponent(id)}${rest}`;

/** Candidate discovery. The server decides who may be seen, on every request. */
export const candidatesApi = {
  search: async ({ skills, status, cursor }, { signal } = {}) => {
    const res = await http.get('/candidates', {
      params: { skill: skills, status, ...(cursor && { cursor }) },
      paramsSerializer: REPEATED,
      signal,
    });
    return { items: res.data.data, nextCursor: res.data.meta.nextCursor };
  },
  get: async (id, { signal } = {}) => (await http.get(path(id), { signal })).data.data,
  skill: async (id, slug, { cursor } = {}, { signal } = {}) => {
    const res = await http.get(path(id, `/skills/${encodeURIComponent(slug)}`), {
      params: cursor ? { cursor } : {},
      signal,
    });
    return { ...res.data.data, nextCursor: res.data.meta.nextCursor };
  },
};
