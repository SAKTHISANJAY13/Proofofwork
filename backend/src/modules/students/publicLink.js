import { randomToken, sha256 } from '@proofwork/shared/crypto';

/**
 * Public profile links (P4-8): a 256-bit random token; only its SHA-256 hash is stored.
 * The link is shown to the student once, when created or regenerated.
 *
 * The token goes in the URL fragment (/p#<token>), like email links: browsers never
 * send fragments to servers, so the frontend host's logs and Referer headers never
 * see it. The frontend sends it to the API in the X-Profile-Token header, never in a
 * path or query string, and the API's logger redacts that header.
 */
export const PUBLIC_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function issuePublicLinkToken() {
  const token = randomToken(32);
  return { token, tokenHash: sha256(token), urlPath: `/p#${token}` };
}

export const hashPublicToken = (token) => sha256(token);

export const PUBLIC_TOKEN_HEADER = 'x-profile-token';

/**
 * Defence in depth: the token belongs only in the header. If a client ever puts
 * something after /api/public/profile(s) (a path segment or query string), it is
 * masked before the URL is logged.
 */
export function maskSensitiveUrl(url) {
  return typeof url === 'string'
    ? url.replace(/(\/public\/profiles?)(?=[/?#]).*$/, '$1/[redacted]')
    : url;
}
