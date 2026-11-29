import { http } from '../../services/http.js';

/** Lists are sent as repeated parameters (?skill=a&skill=b), as the API expects. */
export const REPEATED = { indexes: null };

/** The filters that are set, as query parameters. */
export function listParams({ q, difficulty, skills, status, cursor }) {
  return {
    ...(q && { q }),
    ...(difficulty && { difficulty }),
    ...(skills?.length && { skill: skills }),
    ...(status && { status }),
    ...(cursor && { cursor }),
  };
}

/** Published challenges, for any signed-in user. */
export const challengesApi = {
  /** One page, newest first. */
  list: async (filters, { signal } = {}) => {
    const res = await http.get('/challenges', {
      params: listParams(filters),
      paramsSerializer: REPEATED,
      signal,
    });
    return { items: res.data.data, nextCursor: res.data.meta.nextCursor };
  },
  get: async (slug, { signal } = {}) =>
    (await http.get(`/challenges/${encodeURIComponent(slug)}`, { signal })).data.data,
};
