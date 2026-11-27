import { http } from '../../services/http.js';

const data = (res) => res.data.data;

// Profile writes each return the whole updated profile. Sending them one at a time
// means a slower earlier response can never overwrite a newer one.
let queue = Promise.resolve();
function inOrder(task) {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}

/** The signed-in student's own data (API S1–S7). No call takes a user id. */
export const studentsApi = {
  getProfile: async ({ signal } = {}) => data(await http.get('/students/me/profile', { signal })),
  updateProfile: (changes) =>
    inOrder(async () => data(await http.patch('/students/me/profile', changes))),
  setDiscoverable: (discoverable) =>
    inOrder(async () => data(await http.patch('/students/me/visibility', { discoverable }))),
  /** Creates or regenerates the link. The raw URL path is returned only this once. */
  createPublicLink: async () => data(await http.post('/students/me/public-link')),
  revokePublicLink: () => http.delete('/students/me/public-link'),
  listClaims: async ({ signal } = {}) => data(await http.get('/students/me/skills', { signal })),
  claimSkill: async (skillId) => data(await http.post('/students/me/skills', { skillId })),
  unclaimSkill: (skillId) => http.delete(`/students/me/skills/${skillId}`),
};
