import { http } from '../../services/http.js';

/**
 * The public profile (API PB1). The link's secret token goes ONLY in a header,
 * never in the path or query string, and is sent without credentials or any
 * session handling.
 */
export const publicProfileApi = {
  get: async (token, { signal } = {}) =>
    (
      await http.get('/public/profile', {
        headers: { 'X-Profile-Token': token },
        withCredentials: false,
        skipAuthRetry: true,
        signal,
      })
    ).data.data,
};
