import { http } from '../../services/http.js';

const data = (res) => res.data.data;
const base = (orgId) => `/organizations/${orgId}`;

/** The employer's own organization (API O1–O10). The server authorizes every call. */
export const organizationsApi = {
  /** { organization, role }, or null when the employer has no organization. */
  getMine: async ({ signal } = {}) => data(await http.get('/organizations/me', { signal })),
  create: async (body) => data(await http.post('/organizations', body)),
  update: async (orgId, changes) => data(await http.patch(base(orgId), changes)),
  resubmit: async (orgId) => data(await http.post(`${base(orgId)}/resubmit`, {})),

  listMembers: async (orgId, { signal } = {}) =>
    data(await http.get(`${base(orgId)}/members`, { signal })),
  changeRole: async (orgId, userId, role) =>
    data(await http.patch(`${base(orgId)}/members/${userId}`, { role })),
  /** Remove someone, or leave (your own id). */
  removeMember: (orgId, userId) => http.delete(`${base(orgId)}/members/${userId}`),

  listInvites: async (orgId, { signal } = {}) =>
    data(await http.get(`${base(orgId)}/invites`, { signal })),
  createInvite: async (orgId, body) => data(await http.post(`${base(orgId)}/invites`, body)),
  revokeInvite: (orgId, inviteId) => http.delete(`${base(orgId)}/invites/${inviteId}`),
};
