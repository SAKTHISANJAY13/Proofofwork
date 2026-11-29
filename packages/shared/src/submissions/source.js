/**
 * What may be submitted as source code, shared by the API's validator and the model.
 * Nothing is trimmed or rewritten: what is stored is exactly what was sent. The
 * reasons never quote the code.
 */
import { createHash } from 'node:crypto';
import { SUBMISSION_LIMITS } from '../constants/index.js';

/** Every control character except tab, line feed and carriage return. */
const FORBIDDEN_CONTROL = /[^\P{Cc}\t\n\r]/u;

export const sourceByteLength = (source) => Buffer.byteLength(source, 'utf8');

export const hashSource = (source) => createHash('sha256').update(source, 'utf8').digest('hex');

/** @returns {null | 'NOT_TEXT' | 'EMPTY' | 'TOO_LARGE' | 'INVALID_CHARACTERS'} */
export function sourceProblem(source) {
  if (typeof source !== 'string') return 'NOT_TEXT';
  // Half of a surrogate pair can't be encoded: storing it would change the code.
  if (!source.isWellFormed()) return 'INVALID_CHARACTERS';
  if (source.trim() === '') return 'EMPTY';
  if (sourceByteLength(source) > SUBMISSION_LIMITS.SOURCE_BYTES_MAX) return 'TOO_LARGE';
  if (FORBIDDEN_CONTROL.test(source)) return 'INVALID_CHARACTERS';
  return null;
}
