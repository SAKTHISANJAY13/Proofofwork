import { submissionsApi } from './api.js';
import { draftStore } from './draftStore.js';

/**
 * Submit what is in the editor. The bookkeeping happens here rather than in the
 * component, so it is done even if the student has moved to another page meanwhile.
 *
 * @param {string} userId
 * @param {{ challenge: string, version: number, language: string, sourceCode: string }} input
 */
export async function sendDraft(userId, input) {
  const requestId = draftStore.requestIdFor(userId, input);
  try {
    const submission = await submissionsApi.create({ ...input, requestId });
    draftStore.save(userId, input.challenge, { sent: input.sourceCode, request: null });
    return submission;
  } catch (error) {
    // The server knows this id for something else: use a new one next time.
    if (error.code === 'CONFLICT') draftStore.save(userId, input.challenge, { request: null });
    throw error;
  }
}
