import { http } from '../../services/http.js';

const data = (res) => res.data.data;

/** The receiving end of an invitation (I1, I2). The token travels only in the body. */
export const invitesApi = {
  preview: async (token, { signal } = {}) =>
    data(await http.post('/invites/preview', { token }, { signal })),
  accept: async (token) => data(await http.post('/invites/accept', { token })),
};
