import { http } from '../../../services/http.js';
import { REPEATED, listParams } from '../../challenges/api.js';

const data = (res) => res.data.data;
const BASE = '/admin/challenges';
const challenge = (id) => `${BASE}/${encodeURIComponent(id)}`;
const draft = (id) => `${challenge(id)}/draft`;
const draftTest = (id, testId) => `${draft(id)}/tests/${encodeURIComponent(testId)}`;
const version = (id, number) => `${challenge(id)}/versions/${encodeURIComponent(number)}`;
/** DELETE requests carry the revision in a JSON body. */
const remove = (url, revision) => http.delete(url, { data: { revision } });

/**
 * Challenge management (administrators only; the server enforces it). Every change
 * sends the revision that was on screen, and answers with the challenge as it now is.
 */
export const adminChallengesApi = {
  list: async (filters, { signal } = {}) => {
    const res = await http.get(BASE, {
      params: listParams(filters),
      paramsSerializer: REPEATED,
      signal,
    });
    return { items: res.data.data, nextCursor: res.data.meta.nextCursor };
  },
  get: async (id, { signal } = {}) => data(await http.get(challenge(id), { signal })),
  version: async (id, number, { signal } = {}) =>
    data(await http.get(version(id, number), { signal })),
  testCase: async (id, number, testId, { signal } = {}) =>
    data(await http.get(`${version(id, number)}/tests/${encodeURIComponent(testId)}`, { signal })),

  create: async (body) => data(await http.post(BASE, body)),
  editDraft: async (id, body) => data(await http.patch(draft(id), body)),
  startDraft: async (id, revision) => data(await http.post(draft(id), { revision })),
  discardDraft: async (id, revision) => data(await remove(draft(id), revision)),

  addTest: async (id, body) => data(await http.post(`${draft(id)}/tests`, body)),
  replaceTest: async (id, testId, body) => data(await http.put(draftTest(id, testId), body)),
  removeTest: async (id, testId, revision) => data(await remove(draftTest(id, testId), revision)),
  reorderTests: async (id, revision, testIds) =>
    data(await http.put(`${draft(id)}/test-order`, { revision, testIds })),

  publish: async (id, revision, changeNote) =>
    data(
      await http.post(`${challenge(id)}/publish`, {
        revision,
        ...(changeNote && { changeNote }),
      }),
    ),
  archive: async (id, revision) => data(await http.post(`${challenge(id)}/archive`, { revision })),
  remove: async (id, revision) => {
    await remove(challenge(id), revision);
  },
  /** Ask for a published version's reference solution to be checked. */
  validate: async (id, number) => {
    await http.post(`${version(id, number)}/validate`, {});
  },
};
