/**
 * What a provider adapter throws. It carries no provider message: that text could
 * quote the request.
 */
export class AiProviderError extends Error {
  /**
   * @param {'UNAVAILABLE' | 'INVALID'} kind UNAVAILABLE: no answer. INVALID: an answer
   *   that can't be used (refused, cut off, not JSON)
   */
  constructor(kind, { status = null, cause = null } = {}) {
    super(`AI provider: ${kind}`);
    this.name = 'AiProviderError';
    this.kind = kind;
    this.status = status;
    this.reason = cause;
  }
}
