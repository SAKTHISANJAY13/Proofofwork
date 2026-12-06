/**
 * TEMPORARY. Finds out which hostname a hosted worker cannot resolve (ENOTFOUND).
 * Remove this file, its test and the one call in index.js when the cause is fixed.
 *
 * Off unless `HOSTED_DNS_DIAGNOSTICS=true`. When on, it runs once, just before the
 * worker connects to MongoDB, and only LOOKS: it opens no database or Redis connection,
 * changes no setting, and cannot stop the worker (every failure is caught and logged).
 * The worker's own connection code is untouched, so the original error still surfaces.
 *
 * It asks DNS the same questions the real clients do:
 *   - MongoDB `mongodb+srv://`: the driver resolves an SRV record (`_mongodb._tcp.<host>`)
 *     and a TXT record with Node's resolver (c-ares), then connects to the hosts the SRV
 *     record names. Looking up the seed host as an ordinary address is NOT that, so it is
 *     not used as the test: the SRV and TXT lookups are, and then each discovered host.
 *   - Redis and plain `mongodb://` hosts: the client connects by name through the
 *     operating system's lookup (getaddrinfo), so that is what is tried, with the
 *     c-ares answer beside it to tell the two paths apart.
 *
 * What it may log: whether a setting is present, the scheme, hostnames, record counts,
 * ports of discovered hosts, error codes, durations. Never a URL, a user name, a
 * password, a query string, a TXT record's text or any secret. A value that does not
 * parse is reported as "malformed" with a fixed reason and none of its text, because a
 * misquoted password can look like a host name.
 *
 * Time: the whole run has ONE budget (5 s by default), not one per lookup. Each lookup
 * gets at most what is left of it, nothing new is started once it is spent, and the
 * caller never waits longer than the budget plus a small grace. At most one operating
 * system lookup (which uses libuv's small thread pool, shared with the MongoDB
 * driver's own lookups) is outstanding at a time, so a hanging one cannot starve the
 * real connection.
 */
import dns from 'node:dns/promises';

export const DEFAULT_BUDGET_MS = 5_000;
export const DEFAULT_TIMEOUT_MS = 2_000; // the most one lookup may take, within the budget
const GRACE_MS = 250; // how far past the budget the caller may be kept waiting
// c-ares results that mean "the DNS server is not answering": our own timeout, or c-ares
// giving up by itself. Definitive answers (ENOTFOUND, ENODATA, ...) are not in the set.
const DNS_SILENT = new Set(['DIAG_TIMEOUT', 'ETIMEOUT']);
export const ENV_FLAG = 'HOSTED_DNS_DIAGNOSTICS';

/** Only the exact word "true" turns it on. */
export const diagnosticsEnabled = (source) => source?.[ENV_FLAG] === 'true';

const HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i;

/**
 * The host names in a connection string, and nothing else about it.
 * Returns `{ ok: true, scheme, hosts }` or `{ ok: false, reason }` with a fixed reason.
 */
export function parseHosts(value, schemes) {
  if (typeof value !== 'string' || value.trim() === '') return { ok: false, reason: 'missing' };
  // The authority (credentials and hosts) ends at the first "/", "?" or "#". What follows
  // is split into the delimiter and the rest, so the query string is never read as part
  // of the authority.
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([/?#]?)(.*)$/is.exec(value.trim());
  if (!match || !schemes.includes(match[1].toLowerCase())) {
    return { ok: false, reason: 'unexpected scheme or not a URL' };
  }
  const [, scheme, authority, delimiter, rest] = match;
  // If an unencoded "/", "?" or "#" inside a password ended the authority early, the real
  // "@" is still to come, so what looks like a host may be a piece of a password. That
  // shows as an "@" in the path, or, when the authority ended at "?" or "#", anywhere
  // after it. An "@" inside a query value after a path ("/db?appName=a@b") is ordinary.
  const afterPath = delimiter === '/' ? rest.search(/[?#]/) : 0;
  const path = delimiter === '/' ? (afterPath === -1 ? rest : rest.slice(0, afterPath)) : rest;
  if (path.includes('@')) return { ok: false, reason: 'unencoded characters in credentials' };
  // Hosted URLs always carry credentials, and production refuses ones without. Without
  // an "@" nothing tells a host from a bare secret ("rediss://my-secret-password"), so
  // nothing is read from it: a secret is never promoted to a host name.
  const at = authority.lastIndexOf('@');
  if (at === -1)
    return { ok: false, reason: 'no credentials separator so a host cannot be told from a secret' };
  const userinfo = authority.slice(0, at);
  // An "@" inside the credentials makes the split ambiguous: part of a password could
  // be taken for the host.
  if (userinfo.includes('@')) return { ok: false, reason: 'unencoded characters in credentials' };
  if (!userinfo.includes(':'))
    return { ok: false, reason: 'credentials are not in user and password form' };
  const hosts = [];
  for (const part of authority.slice(at + 1).split(',')) {
    const hostPort = /^([^:]+)(?::(\d{1,5}))?$/.exec(part);
    if (!hostPort || !HOST.test(hostPort[1])) {
      return { ok: false, reason: 'host is not a valid name' };
    }
    hosts.push(hostPort[1].toLowerCase());
  }
  return { ok: true, scheme: scheme.toLowerCase(), hosts };
}

/** A short, loggable code for a failure: a DNS code, an error name, or a fixed word. */
function failureCode(err) {
  const code = typeof err?.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(err.code);
  if (code) return err.code;
  return typeof err?.name === 'string' && /^[A-Za-z]\w{0,60}$/.test(err.name) ? err.name : 'ERROR';
}

/**
 * Runs `attempt` for at most `min(timeoutMs, what is left of the budget)`. Never rejects.
 * Starts nothing once the budget is spent. An attempt may return SKIP (not started).
 * @returns {Promise<{ ok: true, value: any, ms: number } | { ok: false, code: string, ms: number, skipped?: true }>}
 */
const SKIP = Symbol('skipped');
async function timed(attempt, { timeoutMs, deadline }) {
  const started = Date.now();
  const limit = Math.min(timeoutMs, deadline - started);
  if (limit <= 0) return { ok: false, code: 'DIAG_TIMEOUT', ms: 0, skipped: true };
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), limit);
    timer.unref?.();
  });
  try {
    const result = await Promise.race([
      Promise.resolve()
        .then(attempt)
        .then((value) => (value === SKIP ? { skipped: true } : { value })),
      timeout,
    ]);
    const ms = Date.now() - started;
    if (result.skipped) return { ok: false, code: 'DIAG_TIMEOUT', ms, skipped: true };
    return result.timedOut ? { ok: false, code: 'DIAG_TIMEOUT', ms } : { ok: true, ...result, ms };
  } catch (err) {
    return { ok: false, code: failureCode(err), ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {object} opts
 * @param {{ REDIS_URL?: string, MONGODB_URI?: string }} opts.env  the worker's parsed settings
 * @param {import('pino').Logger} opts.logger
 * @param {object} [opts.resolver]  `lookup`, `resolve4`, `resolveSrv`, `resolveTxt`, `getServers` (tests)
 * @param {number} [opts.timeoutMs]  the most one lookup may take
 * @param {number} [opts.budgetMs]  the most the whole run may take
 * @returns {Promise<{ failures: number }>}
 */
export async function runHostedDnsDiagnostics({
  env,
  logger,
  resolver = dns,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  budgetMs = DEFAULT_BUDGET_MS,
}) {
  const log = logger.child({ diagnostic: 'hosted-dns' });
  const started = Date.now();
  const limits = { timeoutMs, deadline: started + budgetMs };
  const run = (attempt) => timed(attempt, limits);
  let failures = 0;
  let lookupPending = false;
  // One operating system lookup at a time: if one is still hanging, the thread it holds
  // is not joined by more, and later ones are skipped instead.
  const osLookup = (host) => {
    if (lookupPending) return SKIP;
    lookupPending = true;
    const pending = Promise.resolve().then(() => resolver.lookup(host, { all: true }));
    const done = () => {
      lookupPending = false;
    };
    pending.then(done, done);
    return pending;
  };
  const report = (step, host, outcome, extra = {}) => {
    const { ok, code, ms } = outcome;
    if (!ok) failures += 1;
    const fields = {
      step,
      host,
      ok,
      ms,
      ...(ok ? {} : { code }),
      ...(outcome.skipped && { skipped: true }),
      ...extra,
    };
    (ok ? log.info : log.warn).call(log, fields, `DNS ${step}`);
  };

  /** getaddrinfo (what sockets use) and c-ares (what the MongoDB SRV path uses). */
  const addressChecks = async (step, host) => {
    // c-ares first: it uses no thread-pool slot and a timed-out query cannot linger.
    const cares = await run(() => resolver.resolve4(host));
    // getaddrinfo cannot be cancelled: after a timeout it holds one of libuv's four
    // threads until the system resolver gives up, and the MongoDB driver connects through
    // the same threads. If DNS did not even answer c-ares in time (our timeout, or c-ares
    // giving up with ETIMEOUT), it would hang here too, so it is not started.
    const system = DNS_SILENT.has(cares.code)
      ? { ok: false, code: 'DIAG_TIMEOUT', ms: 0, skipped: true }
      : await run(() => osLookup(host));
    report(`${step}.lookup`, host, system, system.ok ? { addresses: system.value.length } : {});
    report(`${step}.resolve4`, host, cares, cares.ok ? { addresses: cares.value.length } : {});
  };

  try {
    log.info({ step: 'start', servers: safeServers(resolver) }, 'DNS diagnostics running');

    // Redis
    const redis = parseHosts(env?.REDIS_URL, ['redis', 'rediss']);
    log.info(
      { step: 'redis.setting', present: Boolean(env?.REDIS_URL), parsed: redis.ok },
      'Redis',
    );
    if (redis.ok) {
      for (const host of redis.hosts) await addressChecks('redis', host);
    } else if (env?.REDIS_URL) {
      failures += 1;
      log.warn({ step: 'redis.parse', reason: redis.reason }, 'REDIS_URL did not parse');
    }

    // MongoDB
    const mongo = parseHosts(env?.MONGODB_URI, ['mongodb', 'mongodb+srv']);
    log.info(
      {
        step: 'mongodb.setting',
        present: Boolean(env?.MONGODB_URI),
        parsed: mongo.ok,
        ...(mongo.ok && { scheme: mongo.scheme }),
      },
      'MongoDB',
    );
    if (!mongo.ok) {
      if (env?.MONGODB_URI) {
        failures += 1;
        log.warn({ step: 'mongodb.parse', reason: mongo.reason }, 'MONGODB_URI did not parse');
      }
    } else if (mongo.scheme === 'mongodb') {
      for (const host of mongo.hosts) await addressChecks('mongodb', host);
    } else if (mongo.hosts.length !== 1) {
      failures += 1;
      log.warn(
        { step: 'mongodb.parse', reason: 'mongodb+srv needs exactly one host' },
        'MONGODB_URI',
      );
    } else {
      const [seed] = mongo.hosts;
      const [srv, txt] = await Promise.all([
        run(() => resolver.resolveSrv(`_mongodb._tcp.${seed}`)),
        run(() => resolver.resolveTxt(seed)),
      ]);
      report('mongodb.srv', `_mongodb._tcp.${seed}`, srv, {
        ...(srv.ok && { records: srv.value.length }),
      });
      // The text of a TXT record is connection options; only whether it exists is said.
      report('mongodb.txt', seed, txt, { ...(txt.ok && { records: txt.value.length }) });
      if (srv.ok) {
        const found = srv.value
          .map((record) => String(record?.name ?? '').toLowerCase())
          .filter((name) => HOST.test(name));
        for (const host of [...new Set(found)]) await addressChecks('mongodb.shard', host);
      }
    }
  } catch (err) {
    // Diagnostics must never be the reason a worker stops.
    failures += 1;
    log.warn({ step: 'diagnostics', code: failureCode(err) }, 'DNS diagnostics stopped early');
  }
  log.info(
    {
      step: 'done',
      failures,
      ms: Date.now() - started,
      budgetSpent: Date.now() >= limits.deadline,
    },
    'DNS diagnostics finished',
  );
  return { failures };
}

function safeServers(resolver) {
  try {
    return resolver.getServers().filter((server) => typeof server === 'string');
  } catch {
    return [];
  }
}

/**
 * The one call index.js makes. Does nothing, and returns null, unless the flag is the
 * exact word "true".
 */
export async function maybeRunHostedDnsDiagnostics({
  source = process.env,
  budgetMs = DEFAULT_BUDGET_MS,
  ...rest
}) {
  if (!diagnosticsEnabled(source)) return null;
  // However the run behaves, the caller gets control back within the budget plus a
  // small grace; what is still running then starts nothing new (its budget is spent).
  let timer;
  const stop = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs + GRACE_MS);
    timer.unref?.();
  });
  try {
    return await Promise.race([runHostedDnsDiagnostics({ ...rest, budgetMs }), stop]);
  } catch {
    return null; // never the reason a worker stops
  } finally {
    clearTimeout(timer);
  }
}
