import { http } from '../../services/http.js';

const e = encodeURIComponent;
const org = (orgId) => `/organizations/${e(orgId)}`;
const entry = (orgId, id) => `${org(orgId)}/saved-candidates/${e(id)}`;
const notes = (orgId, id) => `${org(orgId)}/candidates/${e(id)}/notes`;

/** The organization's shortlist and private notes. The server decides who may use it. */
export const shortlistApi = {
  list: async (orgId, { cursor } = {}, { signal } = {}) => {
    const res = await http.get(`${org(orgId)}/saved-candidates`, {
      params: cursor ? { cursor } : {},
      signal,
    });
    return { items: res.data.data, nextCursor: res.data.meta.nextCursor };
  },
  save: async (orgId, id) => {
    await http.put(entry(orgId, id));
  },
  remove: async (orgId, id) => {
    await http.delete(entry(orgId, id));
  },
  notes: async (orgId, id, { signal } = {}) =>
    (await http.get(notes(orgId, id), { signal })).data.data,
  addNote: async (orgId, id, body) => (await http.post(notes(orgId, id), { body })).data.data,
  updateNote: async (orgId, id, noteId, { body, revision }) =>
    (await http.patch(`${notes(orgId, id)}/${e(noteId)}`, { body, revision })).data.data,
  removeNote: async (orgId, id, noteId) => {
    await http.delete(`${notes(orgId, id)}/${e(noteId)}`);
  },
};
