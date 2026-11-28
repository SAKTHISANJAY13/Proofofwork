export const URL_MAX = 200;

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Parse a user-supplied web address, or return null unless it is safe to show as a
 * link: https only, a public domain name (no IP address, localhost or single-label
 * host), no embedded credentials, no whitespace, at most 200 characters.
 * ProofWork never fetches these addresses from the server.
 *
 * @returns {URL | null}
 */
export function parseSafeHttpsUrl(value) {
  if (typeof value !== 'string' || value.length > URL_MAX || /\s/.test(value)) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (IPV4.test(host) || host.startsWith('[') || host === 'localhost' || !host.includes('.'))
    return null;
  return url;
}
