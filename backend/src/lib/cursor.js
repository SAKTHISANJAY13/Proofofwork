import { hmac, safeEqual } from '@proofwork/shared/crypto';
import { AppError } from './AppError.js';

/**
 * Pagination cursors (docs/api-contracts.md §1): base64url JSON of the last row's
 * `{sortValue, _id}`, signed so a client can't edit it. `scope` names the list, so a
 * cursor from one list is refused by another.
 */
const sign = (secret, scope, body) => hmac(secret, `cursor:${scope}`, body);

export function encodeCursor(secret, scope, { sortValue, id }) {
  const body = Buffer.from(JSON.stringify({ sortValue, _id: String(id) })).toString('base64url');
  return `${body}.${sign(secret, scope, body)}`;
}

/** @returns {{ sortValue: unknown, id: string }} dates come back as ISO strings */
export function decodeCursor(secret, scope, cursor) {
  const [body, signature, ...rest] = cursor.split('.');
  if (!body || !signature || rest.length || !safeEqual(signature, sign(secret, scope, body))) {
    throw new AppError('VALIDATION_ERROR', 400, 'Request validation failed', [
      { path: 'cursor', message: 'Invalid cursor.' },
    ]);
  }
  const { sortValue, _id } = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  return { sortValue, id: _id };
}
