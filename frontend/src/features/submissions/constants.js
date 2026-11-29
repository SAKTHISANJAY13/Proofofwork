// Mirrors server rules; rules.parity.test.js fails if they drift.
export const SOURCE_BYTES_MAX = 64 * 1024;
export const PER_MINUTE = 5;
export const PER_DAY = 100;

/** States that can still change, so are worth asking about again. */
export const ACTIVE_STATES = Object.freeze(['QUEUED', 'PROCESSING']);

const FORBIDDEN_CONTROL = /[^\P{Cc}\t\n\r]/u;
const encoder = new TextEncoder();

export const sourceByteLength = (source) => encoder.encode(source).length;

/** @returns {null | 'NOT_TEXT' | 'EMPTY' | 'TOO_LARGE' | 'INVALID_CHARACTERS'} */
export function sourceProblem(source) {
  if (typeof source !== 'string') return 'NOT_TEXT';
  if (!source.isWellFormed()) return 'INVALID_CHARACTERS';
  if (source.trim() === '') return 'EMPTY';
  if (sourceByteLength(source) > SOURCE_BYTES_MAX) return 'TOO_LARGE';
  if (FORBIDDEN_CONTROL.test(source)) return 'INVALID_CHARACTERS';
  return null;
}

/** What to say about a problem. An empty editor needs no complaint. */
export const SOURCE_MESSAGES = Object.freeze({
  TOO_LARGE: 'Source code must be 64 KB or smaller.',
  INVALID_CHARACTERS: 'Remove control characters and invalid text from your code.',
});
