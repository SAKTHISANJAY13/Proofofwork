import { http } from '../../services/http.js';

const data = (res) => res.data.data;
const base = (id) => `/admin/organizations/${id}`;

/** Organization review (AD1–AD6). The server allows these for administrators only. */
export const reviewApi = {
  /** One page of the queue, oldest submission first. */
  list: async ({ status, q, cursor }, { signal } = {}) => {
    const params = { status, ...(q && { q }), ...(cursor && { cursor }) };
    const res = await http.get('/admin/organizations', { params, signal });
    return { items: res.data.data, nextCursor: res.data.meta.nextCursor };
  },
  get: async (id, { signal } = {}) => data(await http.get(base(id), { signal })),
  approve: async (id, revision) => data(await http.post(`${base(id)}/approve`, { revision })),
  reject: async (id, revision, reason) =>
    data(await http.post(`${base(id)}/reject`, { revision, reason })),
  suspend: async (id, reason) => data(await http.post(`${base(id)}/suspend`, { reason })),
  reactivate: async (id) => data(await http.post(`${base(id)}/reactivate`, {})),
};

/** Only the parameters that have a value. */
const given = (params) => Object.fromEntries(Object.entries(params).filter(([, v]) => v));

const page = async (path, params, signal) => {
  const res = await http.get(path, { params: given(params), signal });
  return { items: res.data.data, nextCursor: res.data.meta.nextCursor };
};
const read = async (path, signal) => data(await http.get(path, { signal }));
const user = (id) => `/admin/users/${encodeURIComponent(id)}`;

/** Platform administration. The server allows these for administrators only. */
export const adminApi = {
  stats: ({ signal } = {}) => read('/admin/stats', signal),
  operations: ({ signal } = {}) => read('/admin/operations', signal),
  skills: ({ signal } = {}) => read('/admin/skills', signal),
  users: ({ q, role, status, cursor }, { signal } = {}) =>
    page('/admin/users', { q, role, status, cursor }, signal),
  user: (id, { signal } = {}) => read(user(id), signal),
  suspendUser: async (id, reason) => data(await http.post(`${user(id)}/suspend`, { reason })),
  reactivateUser: async (id) => data(await http.post(`${user(id)}/reactivate`, {})),
  auditLog: ({ action, targetType, targetId, cursor }, { signal } = {}) =>
    page('/admin/audit-logs', { action, targetType, targetId, cursor }, signal),
};
