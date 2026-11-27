/**
 * An expected, client-facing error. Services throw these; the central error handler
 * turns them into the standard error response. Anything that is NOT an AppError is
 * treated as an unexpected bug and returned as a generic 500.
 */
export class AppError extends Error {
  /**
   * @param {string} code      Stable machine-readable code, e.g. 'NOT_FOUND'
   * @param {number} status    HTTP status
   * @param {string} message   Safe, human-readable message
   * @param {unknown} [details] Optional structured details (e.g. validation issues)
   */
  constructor(code, status, message, details) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}
