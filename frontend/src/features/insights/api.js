import { http } from '../../services/http.js';

/** Generating waits for the AI provider, which can take two tries of 30 seconds. */
export const GENERATE_TIMEOUT_MS = 75_000;

/** The signed-in student's own skill guidance. No id is ever sent. */
export const insightsApi = {
  overview: async ({ signal } = {}) => (await http.get('/insights/me', { signal })).data.data,
  /** `consentVersion` is sent only when the student has just agreed to it. */
  generate: async (consentVersion) => {
    const body = consentVersion ? { consent: { version: consentVersion, adult: true } } : {};
    const res = await http.post('/insights/me/analysis', body, { timeout: GENERATE_TIMEOUT_MS });
    return res.data.data;
  },
  remove: async () => {
    await http.delete('/insights/me/analysis');
  },
};
