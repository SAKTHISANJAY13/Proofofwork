import { http } from '../../services/http.js';

const path = (id, rest = '') => `/submissions/${encodeURIComponent(id)}${rest}`;
const data = async (request) => (await request).data.data;

/** The signed-in student's own submissions. */
export const submissionsApi = {
  /** `{challenge, version, language, sourceCode, requestId}`; resolves once stored. */
  create: (body) => data(http.post('/submissions', body)),
  retry: (id) => data(http.post(path(id, '/retry'))),
  /** One page, newest first, without source code. */
  list: async ({ challenge, cursor, limit } = {}, { signal } = {}) => {
    const res = await http.get('/submissions', {
      params: {
        ...(challenge && { challenge }),
        ...(cursor && { cursor }),
        ...(limit && { limit }),
      },
      signal,
    });
    return { items: res.data.data, nextCursor: res.data.meta.nextCursor };
  },
  get: (id, { signal } = {}) => data(http.get(path(id), { signal })),
  status: (id, { signal } = {}) => data(http.get(path(id, '/status'), { signal })),
  /** The challenge version it was submitted against. */
  challengeVersion: (id, { signal } = {}) => data(http.get(path(id, '/challenge'), { signal })),
};
