import { hmac, randomToken, safeEqual } from '@proofwork/shared/crypto';

const LABEL = 'csrf';

/**
 * Signed double-submit CSRF token: "<nonce>.<HMAC(secret, nonce:sessionId|anon)>".
 * Binding the signature to the session means a token planted by another site or a
 * sibling subdomain (cookie tossing) is useless: it won't verify for this session.
 */
export function createCsrfToken(secret, sessionId) {
  const nonce = randomToken(18);
  return `${nonce}.${hmac(secret, LABEL, `${nonce}:${sessionId ?? 'anon'}`)}`;
}

export function verifyCsrfToken(secret, token, sessionId) {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const [nonce, signature] = parts;
  return safeEqual(signature, hmac(secret, LABEL, `${nonce}:${sessionId ?? 'anon'}`));
}
