/**
 * Profile link validation and normalization. Returns the normalized https URL, or
 * null when the value is not acceptable for that kind of link.
 *
 * Policy:
 * - All links: https only; a real domain name (no IP addresses, no localhost, no
 *   single-label hosts); no embedded user:password; ≤ 200 characters; no whitespace.
 * - GitHub and LinkedIn: the hostname must be EXACTLY one of the allowed hosts (no
 *   subdomain patterns, no look-alikes, no custom ports), and the path must be a
 *   profile path. The stored value is rebuilt in canonical form.
 * - Portfolio: any https URL on a public domain name. ProofWork never fetches
 *   these URLs server-side (no SSRF exposure); they are only displayed as links,
 *   rendered with rel="noopener noreferrer nofollow".
 */
export const LINK_MAX = 200;

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
export const GITHUB_HOSTS = Object.freeze(['github.com', 'www.github.com']);
export const LINKEDIN_HOSTS = Object.freeze(['linkedin.com', 'www.linkedin.com']);
const GITHUB_USER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const LINKEDIN_HANDLE = /^[A-Za-z0-9][A-Za-z0-9_%-]{2,99}$/;

function parseSafeHttpsUrl(value) {
  if (typeof value !== 'string' || value.length > LINK_MAX || /\s/.test(value)) return null;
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

const pathSegments = (url) => url.pathname.split('/').filter(Boolean);

export function normalizeLink(kind, value) {
  const url = parseSafeHttpsUrl(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();

  if (kind === 'github') {
    const parts = pathSegments(url);
    if (!GITHUB_HOSTS.includes(host) || url.port) return null;
    if (parts.length !== 1 || !GITHUB_USER.test(parts[0]) || url.search || url.hash) return null;
    return `https://github.com/${parts[0]}`;
  }

  if (kind === 'linkedin') {
    const parts = pathSegments(url);
    if (!LINKEDIN_HOSTS.includes(host) || url.port) return null;
    if (parts.length !== 2 || parts[0] !== 'in' || !LINKEDIN_HANDLE.test(parts[1])) return null;
    return `https://www.linkedin.com/in/${parts[1]}`;
  }

  if (kind === 'portfolio') {
    return url.href.length <= LINK_MAX ? url.href : null;
  }
  return null;
}

export const LINK_HINTS = Object.freeze({
  github: 'Use your GitHub profile URL, e.g. https://github.com/your-username',
  linkedin: 'Use your LinkedIn profile URL, e.g. https://www.linkedin.com/in/your-name',
  portfolio: 'Use a full https:// address on a public domain',
});
