/**
 * What a production deployment must not be configured with. Used by the API and the
 * worker. Each check returns what is wrong, as fixed text that never repeats the
 * value, or null.
 *
 * TLS may be left off only for a server on this machine, where nothing crosses a
 * network.
 */
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i;
/** The password in docker-compose.yml, which is public. */
const DEVELOPMENT_PASSWORD = 'proofwork-local-dev';

const isLoopback = (host) => LOOPBACK.test(host);

/** A URL people reach the app at: used for CORS and in emailed links. */
export function publicUrlProblem(value) {
  const url = URL.parse(value);
  if (url?.protocol !== 'https:') return 'must use https in production';
  if (isLoopback(url.hostname)) return 'must not point at this machine in production';
  if (value !== url.origin) return 'must be an origin only, with no path or trailing slash';
  return null;
}

export function redisUrlProblem(value) {
  const url = URL.parse(value);
  if (!url) return 'is not a valid URL';
  if (!url.password) return 'must include a password in production';
  if (url.password === DEVELOPMENT_PASSWORD) return 'must not use the development password';
  if (url.protocol !== 'rediss:' && !isLoopback(url.hostname)) {
    return 'must use TLS (rediss://) unless Redis is on this machine';
  }
  return null;
}

// Not `new URL`: a connection string may list several hosts.
const MONGO =
  /^(mongodb(?:\+srv)?):\/\/(?:([^/?#]*)@)?([^/?#@]+)(?:\/[^?#]*)?(?:\?([^#]*))?(?:#.*)?$/;

export function mongoUriProblem(value) {
  const match = MONGO.exec(value);
  if (!match) return 'is not a valid connection string';
  const [, scheme, userInfo = '', hostList, query = ''] = match;
  const [user, ...password] = userInfo.split(':');
  if (!user || !password.join(':')) return 'must include a user and password in production';

  // Option names are case-insensitive.
  const options = Object.fromEntries(
    [...new URLSearchParams(query)].map(([k, v]) => [k.toLowerCase(), v.toLowerCase()]),
  );
  const unverified = ['tlsinsecure', 'tlsallowinvalidcertificates', 'tlsallowinvalidhostnames'];
  if (unverified.some((name) => options[name] === 'true')) {
    return 'must not turn off certificate checks';
  }
  const { w, journal } = options;
  if (w === '0' || w === '1' || journal === 'false') {
    return 'must not weaken write durability';
  }
  const srv = scheme === 'mongodb+srv';
  const tls = options.tls ?? options.ssl ?? String(srv);
  const local = !srv && hostList.split(',').every((h) => isLoopback(h.replace(/:\d+$/, '')));
  if (tls !== 'true' && !local) return 'must use TLS unless MongoDB is on this machine';
  return null;
}
