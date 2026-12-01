/**
 * The sandbox couldn't do its job. Always the platform's failure, never the
 * submission's. Messages are fixed: nothing the daemon or a program said is repeated,
 * so an error can be logged anywhere.
 */
export class SandboxError extends Error {
  /**
   * @param {string} code one of SANDBOX_ERRORS
   * @param {string} message
   * @param {object} [options]
   * @param {number} [options.status] the daemon's HTTP status
   */
  constructor(code, message, { status, cause } = {}) {
    super(message, { cause });
    this.name = 'SandboxError';
    this.code = code;
    this.status = status;
  }
}

export const SANDBOX_ERRORS = Object.freeze({
  /** The daemon can't be reached, or didn't answer in time. */
  UNAVAILABLE: 'SANDBOX_UNAVAILABLE',
  /** The daemon refused an operation. */
  REFUSED: 'SANDBOX_REFUSED',
  /** The daemon is not the sandbox, or lacks the runtime or the pinned image. */
  NOT_SANDBOX: 'SANDBOX_NOT_VERIFIED',
  /** The container or its runner didn't behave as it must. */
  PROTOCOL: 'SANDBOX_PROTOCOL',
  /** The container outlived the longest time it may exist. */
  DEADLINE: 'SANDBOX_DEADLINE',
  /** The caller gave a job outside the allowed bounds. */
  INVALID_JOB: 'SANDBOX_INVALID_JOB',
});
