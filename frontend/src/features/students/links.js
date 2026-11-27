/**
 * Client-side copy of the server's link rules (backend/src/modules/students/links.js),
 * for immediate feedback. The server stays the authority; links.parity.test.js checks
 * that the two agree.
 */
export const LINK_MAX = 200;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const GITHUB_HOSTS = ['github.com', 'www.github.com'];
const LINKEDIN_HOSTS = ['linkedin.com', 'www.linkedin.com'];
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
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (IPV4.test(host) || host.startsWith('[') || host === 'localhost' || !host.includes('.')) {
    return null;
  }
  return url;
}

export function normalizeLink(kind, value) {
  const url = parseSafeHttpsUrl(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  if (kind === 'github') {
    if (!GITHUB_HOSTS.includes(host) || url.port) return null;
    if (parts.length !== 1 || !GITHUB_USER.test(parts[0]) || url.search || url.hash) return null;
    return `https://github.com/${parts[0]}`;
  }
  if (kind === 'linkedin') {
    if (!LINKEDIN_HOSTS.includes(host) || url.port) return null;
    if (parts.length !== 2 || parts[0] !== 'in' || !LINKEDIN_HANDLE.test(parts[1])) return null;
    return `https://www.linkedin.com/in/${parts[1]}`;
  }
  if (kind === 'portfolio') return url.href.length <= LINK_MAX ? url.href : null;
  return null;
}

/** Add https:// when the student typed a bare address such as github.com/ada. */
export function withScheme(value) {
  const v = value.trim();
  if (!v || /^[a-z][a-z0-9+.-]*:/i.test(v)) return v;
  return `https://${v}`;
}

export const LINK_HINTS = Object.freeze({
  github: 'Use your GitHub profile URL, e.g. https://github.com/your-username',
  linkedin: 'Use your LinkedIn profile URL, e.g. https://www.linkedin.com/in/your-name',
  portfolio: 'Use a full https:// address on a public domain',
});
