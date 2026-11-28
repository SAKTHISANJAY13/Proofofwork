import { http } from '../../services/http.js';

const data = (res) => res.data.data;
const base = (id) => `/admin/organizations/${id}`;

/** Organization review (AD1–AD6). The server allows these for administrators only. */
export const reviewApi = {
  /** One page of the queue, oldest submission first. */
  list: async ({ status, cursor }, { signal } = {}) => {
    const params = { status, ...(cursor && { cursor }) };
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
