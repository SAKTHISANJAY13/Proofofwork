import { readFileSync } from 'node:fs';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from './config/logger.js';
import {
  diagnosticsEnabled,
  maybeRunHostedDnsDiagnostics,
  parseHosts,
  runHostedDnsDiagnostics,
} from './dnsDiagnostics.js';

const REDIS = 'rediss://default:RedisPw!9@peaceful-oyster-1.upstash.io:6379';
const ATLAS =
  'mongodb+srv://dbUser:Sup3rSecret@cluster0.abcde.mongodb.net/proofwork?w=majority&appName=SECRETAPP';
const REDIS_SCHEMES = ['redis', 'rediss'];
const MONGO_SCHEMES = ['mongodb', 'mongodb+srv'];

/** A logger whose output is captured as parsed lines. */
function capture() {
  const lines = [];
  const destination = new Writable({
    write(chunk, _enc, done) {
      lines.push(
        ...String(chunk)
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l)),
      );
      done();
    },
  });
  return { lines, logger: createLogger({ level: 'info', destination }) };
}

const dnsError = (code) =>
  Object.assign(new Error(`query failed for secret-host ${code}`), { code });

/** A resolver where each answer is a value, or an Error to fail with. */
function resolver(answers = {}) {
  const answer = (key, host) => {
    const value = answers[`${key} ${host}`] ?? answers[key];
    if (value instanceof Error) return Promise.reject(value);
    if (value === 'hang') return new Promise(() => {});
    return Promise.resolve(value ?? []);
  };
  return {
    getServers: () => ['10.0.0.2'],
    lookup: (host) => answer('lookup', host),
    resolve4: (host) => answer('resolve4', host),
    resolveSrv: (host) => answer('resolveSrv', host),
    resolveTxt: (host) => answer('resolveTxt', host),
  };
}

const SHARDS = [
  { name: 'ac-aaa-shard-00-00.abcde.mongodb.net', port: 27017 },
  { name: 'ac-aaa-shard-00-01.abcde.mongodb.net', port: 27017 },
];
const HEALTHY = {
  lookup: [{ address: '1.2.3.4' }],
  resolve4: ['1.2.3.4'],
  resolveSrv: SHARDS,
  resolveTxt: [['authSource=admin&replicaSet=SECRETSET']],
};
const everything = (lines) => JSON.stringify(lines);
const step = (lines, name) => lines.find((l) => l.step === name);

describe('parseHosts', () => {
  it('reads only the hostname of a Redis URL', () => {
    expect(parseHosts(REDIS, REDIS_SCHEMES)).toEqual({
      ok: true,
      scheme: 'rediss',
      hosts: ['peaceful-oyster-1.upstash.io'],
    });
  });

  it('reads only the hostname of a mongodb+srv URL', () => {
    expect(parseHosts(ATLAS, MONGO_SCHEMES)).toEqual({
      ok: true,
      scheme: 'mongodb+srv',
      hosts: ['cluster0.abcde.mongodb.net'],
    });
  });

  it('reads every host of a plain mongodb:// list, without ports or credentials', () => {
    expect(parseHosts('mongodb://u:p@a.example:27017,B.example:27018/db', MONGO_SCHEMES)).toEqual({
      ok: true,
      scheme: 'mongodb',
      hosts: ['a.example', 'b.example'],
    });
  });

  it.each([
    ['undefined', undefined],
    ['empty', ''],
    ['blank', '   '],
  ])('reports %s as missing', (_name, value) => {
    expect(parseHosts(value, REDIS_SCHEMES)).toEqual({ ok: false, reason: 'missing' });
  });

  it.each([
    ['not a URL', 'peaceful-oyster.upstash.io:6379'],
    ['the wrong scheme', 'http://host.example'],
    ['an empty host', 'redis://:pw@/0'],
    ['a space in the host', 'redis://:pw@bad host/0'],
    ['a port that is not a number', 'redis://user:pw/x@host'],
    ['an unencoded "/" in the password', 'rediss://default:pa/ss@host.example:6379'],
    ['a placeholder left in', 'rediss://default:pw@<host>.upstash.io:6379'],
  ])('rejects %s, with a fixed reason that quotes nothing', (_name, value) => {
    const result = parseHosts(value, REDIS_SCHEMES);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/^[a-z "]+$/i);
    expect(JSON.stringify(result)).not.toMatch(/pa\/ss|pw|default|user/);
  });
});

describe('diagnostics are off by default', () => {
  it.each([undefined, '', 'false', 'TRUE', 'True', '1', 'yes', ' true'])(
    '%j is off',
    async (flag) => {
      const { lines, logger } = capture();
      const source = flag === undefined ? {} : { HOSTED_DNS_DIAGNOSTICS: flag };
      expect(diagnosticsEnabled(source)).toBe(false);
      expect(
        await maybeRunHostedDnsDiagnostics({ source, env: { REDIS_URL: REDIS }, logger }),
      ).toBeNull();
      expect(lines).toEqual([]);
    },
  );

  it('is on only for the exact word "true"', async () => {
    const { lines, logger } = capture();
    const result = await maybeRunHostedDnsDiagnostics({
      source: { HOSTED_DNS_DIAGNOSTICS: 'true' },
      env: {},
      logger,
      resolver: resolver(),
    });
    expect(result).toEqual({ failures: 0 });
    expect(lines.length).toBeGreaterThan(0);
  });

  it('is called by the worker before it connects to MongoDB, and nowhere else', () => {
    const index = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
    expect(index.indexOf('maybeRunHostedDnsDiagnostics({')).toBeGreaterThan(0);
    expect(index.indexOf('maybeRunHostedDnsDiagnostics({')).toBeLessThan(
      index.indexOf('mongoose.connect('),
    );
  });
});

describe('runHostedDnsDiagnostics', () => {
  it('reports success for Redis, then SRV, TXT and every discovered shard host', async () => {
    const { lines, logger } = capture();
    const result = await runHostedDnsDiagnostics({
      env: { REDIS_URL: REDIS, MONGODB_URI: ATLAS },
      logger,
      resolver: resolver(HEALTHY),
    });
    expect(result).toEqual({ failures: 0 });
    expect(step(lines, 'redis.lookup')).toMatchObject({
      host: 'peaceful-oyster-1.upstash.io',
      ok: true,
      addresses: 1,
    });
    expect(step(lines, 'redis.resolve4')).toMatchObject({ ok: true });
    expect(step(lines, 'mongodb.srv')).toMatchObject({
      host: '_mongodb._tcp.cluster0.abcde.mongodb.net',
      ok: true,
      records: 2,
    });
    expect(step(lines, 'mongodb.txt')).toMatchObject({
      host: 'cluster0.abcde.mongodb.net',
      ok: true,
      records: 1,
    });
    const shards = lines.filter((l) => l.step === 'mongodb.shard.lookup').map((l) => l.host);
    expect(shards).toEqual(SHARDS.map((s) => s.name));
    expect(step(lines, 'start').servers).toEqual(['10.0.0.2']);
    expect(step(lines, 'mongodb.setting')).toMatchObject({
      present: true,
      parsed: true,
      scheme: 'mongodb+srv',
    });
  });

  it('never looks the SRV seed host up as an ordinary address', async () => {
    const asked = [];
    const spy = resolver(HEALTHY);
    for (const key of ['lookup', 'resolve4']) {
      const original = spy[key];
      spy[key] = (host, ...rest) => (asked.push(host), original(host, ...rest));
    }
    await runHostedDnsDiagnostics({
      env: { MONGODB_URI: ATLAS },
      logger: capture().logger,
      resolver: spy,
    });
    expect(asked).not.toContain('cluster0.abcde.mongodb.net');
    expect(asked).toEqual(expect.arrayContaining(SHARDS.map((s) => s.name)));
  });

  it('names the exact host and DNS code when Redis does not resolve', async () => {
    const { lines, logger } = capture();
    const result = await runHostedDnsDiagnostics({
      env: { REDIS_URL: REDIS },
      logger,
      resolver: resolver({ lookup: dnsError('ENOTFOUND'), resolve4: dnsError('ENODATA') }),
    });
    expect(result.failures).toBe(2);
    expect(step(lines, 'redis.lookup')).toMatchObject({
      host: 'peaceful-oyster-1.upstash.io',
      ok: false,
      code: 'ENOTFOUND',
      level: 40,
    });
    expect(step(lines, 'redis.resolve4')).toMatchObject({ ok: false, code: 'ENODATA' });
  });

  it('names the SRV query and its code when only the SRV lookup fails, and finds no shards', async () => {
    const { lines, logger } = capture();
    const result = await runHostedDnsDiagnostics({
      env: { MONGODB_URI: ATLAS },
      logger,
      resolver: resolver({ ...HEALTHY, resolveSrv: dnsError('ENOTFOUND') }),
    });
    expect(result.failures).toBe(1);
    expect(step(lines, 'mongodb.srv')).toMatchObject({
      host: '_mongodb._tcp.cluster0.abcde.mongodb.net',
      ok: false,
      code: 'ENOTFOUND',
    });
    expect(step(lines, 'mongodb.txt')).toMatchObject({ ok: true });
    expect(lines.some((l) => String(l.step).startsWith('mongodb.shard'))).toBe(false);
  });

  it('names the shard host that does not resolve', async () => {
    const { lines, logger } = capture();
    const base = resolver(HEALTHY);
    const bad = SHARDS[1].name;
    const result = await runHostedDnsDiagnostics({
      env: { MONGODB_URI: ATLAS },
      logger,
      resolver: {
        ...base,
        lookup: (host) =>
          host === bad ? Promise.reject(dnsError('ENOTFOUND')) : base.lookup(host),
      },
    });
    expect(result.failures).toBe(1);
    const failed = lines.filter((l) => l.ok === false);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ step: 'mongodb.shard.lookup', host: bad, code: 'ENOTFOUND' });
  });

  it('checks each host of a plain mongodb:// list the way a socket does', async () => {
    const { lines, logger } = capture();
    await runHostedDnsDiagnostics({
      env: { MONGODB_URI: 'mongodb://u:p@a.example:27017,b.example:27017/db' },
      logger,
      resolver: resolver(HEALTHY),
    });
    expect(lines.filter((l) => l.step === 'mongodb.lookup').map((l) => l.host)).toEqual([
      'a.example',
      'b.example',
    ]);
    expect(lines.some((l) => l.step === 'mongodb.srv')).toBe(false);
  });

  it('gives up on a lookup that hangs, with a fixed code, and carries on', async () => {
    const { lines, logger } = capture();
    const started = Date.now();
    const result = await runHostedDnsDiagnostics({
      env: { REDIS_URL: REDIS, MONGODB_URI: ATLAS },
      logger,
      resolver: resolver({ ...HEALTHY, lookup: 'hang', resolveTxt: 'hang' }),
      timeoutMs: 30,
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(step(lines, 'redis.lookup')).toMatchObject({ ok: false, code: 'DIAG_TIMEOUT' });
    expect(step(lines, 'mongodb.txt')).toMatchObject({ ok: false, code: 'DIAG_TIMEOUT' });
    expect(step(lines, 'mongodb.srv')).toMatchObject({ ok: true });
    expect(result.failures).toBeGreaterThanOrEqual(3);
    expect(step(lines, 'done')).toBeDefined();
  });

  it('says what is missing, and does not treat absence as a failure', async () => {
    const { lines, logger } = capture();
    const result = await runHostedDnsDiagnostics({ env: {}, logger, resolver: resolver() });
    expect(result).toEqual({ failures: 0 });
    expect(step(lines, 'redis.setting')).toMatchObject({ present: false, parsed: false });
    expect(step(lines, 'mongodb.setting')).toMatchObject({ present: false, parsed: false });
  });

  it('reports a malformed value without quoting any of it, and still finishes', async () => {
    const { lines, logger } = capture();
    const result = await runHostedDnsDiagnostics({
      env: {
        REDIS_URL: 'rediss://default:pa/ss@host.example',
        MONGODB_URI: 'mongodb+srv://user:secret@',
      },
      logger,
      resolver: resolver(HEALTHY),
    });
    expect(result.failures).toBe(2);
    expect(step(lines, 'redis.parse')).toMatchObject({
      reason: 'unencoded characters in credentials',
    });
    expect(step(lines, 'mongodb.parse')).toBeDefined();
    expect(everything(lines)).not.toMatch(/pa\/ss|secret|default|host\.example/);
  });

  it('survives a resolver that throws outright, and never rethrows', async () => {
    const { lines, logger } = capture();
    const broken = {
      ...resolver(HEALTHY),
      getServers: () => {
        throw new Error('boom');
      },
    };
    await expect(
      runHostedDnsDiagnostics({ env: { REDIS_URL: REDIS }, logger, resolver: broken }),
    ).resolves.toBeDefined();
    expect(step(lines, 'start').servers).toEqual([]);
    expect(step(lines, 'done')).toBeDefined();
  });

  it('does not let a failure escape through the worker entry point', async () => {
    const { logger } = capture();
    const result = await maybeRunHostedDnsDiagnostics({
      source: { HOSTED_DNS_DIAGNOSTICS: 'true' },
      env: { REDIS_URL: REDIS },
      logger: {
        ...logger,
        child: () => {
          throw new Error('logger broke');
        },
      },
      resolver: resolver(),
    });
    expect(result).toBeNull();
  });
});

describe('what is logged', () => {
  it('contains no credential, query parameter, URL, TXT text or error message', async () => {
    const { lines, logger } = capture();
    const failing = resolver({
      ...HEALTHY,
      lookup: dnsError('ENOTFOUND'),
      resolveTxt: [['authSource=admin&replicaSet=SECRETSET']],
    });
    await runHostedDnsDiagnostics({
      env: { REDIS_URL: REDIS, MONGODB_URI: ATLAS },
      logger,
      resolver: failing,
    });
    const text = everything(lines);
    for (const secret of [
      'RedisPw',
      'Sup3rSecret',
      'dbUser',
      'default:',
      'SECRETAPP',
      'appName',
      'w=majority',
      '/proofwork',
      'SECRETSET',
      'replicaSet',
      'authSource',
      'secret-host',
      'rediss://',
      'mongodb+srv://',
      '@',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    // The hostnames and codes that were asked for are present.
    expect(text).toContain('peaceful-oyster-1.upstash.io');
    expect(text).toContain('cluster0.abcde.mongodb.net');
    expect(text).toContain('ENOTFOUND');
  });

  it('logs nothing about any other setting', async () => {
    const { lines, logger } = capture();
    await runHostedDnsDiagnostics({
      env: { REDIS_URL: REDIS, JOB_PAYLOAD_KEY: 'KEYKEYKEY', JWT_ACCESS_SECRET: 'JWTJWTJWT' },
      logger,
      resolver: resolver(HEALTHY),
    });
    expect(everything(lines)).not.toMatch(/KEYKEYKEY|JWTJWTJWT/);
  });
});

afterEach(() => vi.useRealTimers());

/** Values that look like a host name but are, or may be, a secret. None may ever be logged. */
const BARE_SECRETS = [
  ['rediss://my-secret-password', REDIS_SCHEMES],
  ['rediss://my-secret-password:6379', REDIS_SCHEMES],
  ['rediss://my-secret-password/0', REDIS_SCHEMES],
  ['rediss://my-secret-password@', REDIS_SCHEMES],
  ['rediss://my-secret-token@host.example', REDIS_SCHEMES], // no user:password form
  ['redis://12345', REDIS_SCHEMES],
  ['mongodb+srv://my-secret-password', MONGO_SCHEMES],
  ['mongodb://my-secret-password', MONGO_SCHEMES],
  ['mongodb://my-secret-password:27017/db', MONGO_SCHEMES],
  ['mongodb+srv://secretuser:my-secret-password', MONGO_SCHEMES],
  ['mongodb://secretuser:12345', MONGO_SCHEMES],
  ['mongodb+srv://secretuser:my-secret-password@', MONGO_SCHEMES],
  ['mongodb+srv://secretuser:my-secret@password@cluster0.abcde.mongodb.net/db', MONGO_SCHEMES],
  ['mongodb+srv://secretuser:my-secret/password@cluster0.abcde.mongodb.net/db', MONGO_SCHEMES],
  ['mongodb+srv://secretuser:my-secret?password@cluster0.abcde.mongodb.net/db', MONGO_SCHEMES],
];

describe('a bare secret is never read as a host name', () => {
  it.each(BARE_SECRETS)('%s is rejected with a fixed reason', (value, schemes) => {
    const result = parseHosts(value, schemes);
    expect(result.ok).toBe(false);
    expect(result.hosts).toBeUndefined();
    expect(result.reason).toMatch(/^[a-z ]+$/i);
    expect(JSON.stringify(result)).not.toMatch(/my-secret|secretuser|12345|abcde/i);
  });

  it('still accepts a well-formed URL with credentials, whatever they contain', () => {
    expect(parseHosts('rediss://default:my-secret-password@h.example:6379', REDIS_SCHEMES)).toEqual(
      {
        ok: true,
        scheme: 'rediss',
        hosts: ['h.example'],
      },
    );
    expect(parseHosts('rediss://:only-a-password@h.example', REDIS_SCHEMES).ok).toBe(true);
    expect(
      parseHosts('mongodb://u:pa%40ss%2Fw@a.example,b.example/db', MONGO_SCHEMES),
    ).toMatchObject({
      ok: true,
      hosts: ['a.example', 'b.example'],
    });
  });

  describe('an "@" in the query or fragment', () => {
    it.each([
      ['mongodb+srv://u:p@cluster0.abcde.mongodb.net/db?appName=a@b', 'cluster0.abcde.mongodb.net'],
      [
        'mongodb+srv://u:p@cluster0.abcde.mongodb.net/db?a=b&replicaSet=x@y#frag@x',
        'cluster0.abcde.mongodb.net',
      ],
      ['rediss://default:pw@h.example:6379/0?note=x@y', 'h.example'],
      ['mongodb://u:p@a.example,b.example/?authMechanism=x@y', 'a.example'],
    ])('does not make a valid URL be rejected: %s', (value, firstHost) => {
      const result = parseHosts(value, [...REDIS_SCHEMES, ...MONGO_SCHEMES]);
      expect(result.ok).toBe(true);
      expect(result.hosts[0]).toBe(firstHost);
      expect(JSON.stringify(result)).not.toMatch(/appName|x@y|frag|note/);
    });

    it('still rejects an "@" in the path, and an ambiguous one with no path', () => {
      for (const value of [
        'mongodb+srv://u:a@b/c@cluster0.abcde.mongodb.net/db', // "/" inside the password
        'mongodb+srv://u:a@b?c@cluster0.abcde.mongodb.net/db', // "?" inside the password
        'mongodb+srv://u:a@b#c@cluster0.abcde.mongodb.net/db', // "#" inside the password
        'mongodb+srv://u:pa?ss@cluster0.abcde.mongodb.net/db', // no "@" before the "?"
        'mongodb+srv://u:p@cluster0.abcde.mongodb.net?appName=x@y', // no path: cannot be told apart
      ]) {
        const result = parseHosts(value, MONGO_SCHEMES);
        expect(result.ok, value).toBe(false);
        expect(JSON.stringify(result)).not.toMatch(/cluster0|abcde|pa\?ss|a@b/);
      }
    });

    it('never logs the query value', async () => {
      const { lines, logger } = capture();
      await runHostedDnsDiagnostics({
        env: {
          MONGODB_URI:
            'mongodb+srv://dbUser:Sup3rSecret@cluster0.abcde.mongodb.net/db?appName=QUERYVALUE@x',
        },
        logger,
        resolver: resolver(HEALTHY),
      });
      expect(step(lines, 'mongodb.srv')).toMatchObject({ ok: true });
      expect(everything(lines)).not.toMatch(/QUERYVALUE|appName|Sup3rSecret|dbUser|@/);
    });
  });

  it.each(BARE_SECRETS)('%s reaches no DNS lookup and no log field', async (value, schemes) => {
    const { lines, logger } = capture();
    const calls = [];
    const spy = resolver(HEALTHY);
    for (const key of ['lookup', 'resolve4', 'resolveSrv', 'resolveTxt']) {
      const original = spy[key];
      spy[key] = (host, ...rest) => (calls.push([key, host]), original(host, ...rest));
    }
    const env = schemes === REDIS_SCHEMES ? { REDIS_URL: value } : { MONGODB_URI: value };
    const result = await runHostedDnsDiagnostics({ env, logger, resolver: spy });
    expect(result.failures).toBe(1);
    expect(calls).toEqual([]);
    expect(everything(lines)).not.toMatch(/my-secret|secretuser|12345|abcde/i);
    expect(lines.find((l) => /\.parse$/.test(l.step))).toMatchObject({
      reason: expect.stringMatching(/^[a-z ]+$/i),
    });
  });
});

describe('the time budget', () => {
  /** A resolver whose every answer arrives after `delayMs` (or never). */
  const slow = (delayMs, record = []) => {
    const answer = (key, value) => (host) => {
      record.push([key, host]);
      return delayMs === Infinity
        ? new Promise(() => {})
        : new Promise((resolve) => setTimeout(() => resolve(value), delayMs));
    };
    return {
      getServers: () => ['10.0.0.2'],
      lookup: answer('lookup', [{ address: '1.2.3.4' }]),
      resolve4: answer('resolve4', ['1.2.3.4']),
      resolveSrv: answer('resolveSrv', [
        { name: 'a.shard.example' },
        { name: 'b.shard.example' },
        { name: 'c.shard.example' },
      ]),
      resolveTxt: answer('resolveTxt', [['x=1']]),
    };
  };

  it('bounds the whole run, not each lookup', async () => {
    const { lines, logger } = capture();
    const started = Date.now();
    await runHostedDnsDiagnostics({
      env: { REDIS_URL: REDIS, MONGODB_URI: ATLAS },
      logger,
      resolver: slow(Infinity),
      timeoutMs: 10_000, // far more than the budget
      budgetMs: 200,
    });
    const took = Date.now() - started;
    expect(took).toBeLessThan(450); // 200 ms budget + scheduling slack, not 4 x 10 s
    expect(step(lines, 'done')).toMatchObject({ budgetSpent: true });
    const failed = lines.filter((l) => l.ok === false);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((l) => l.code === 'DIAG_TIMEOUT')).toBe(true);
  });

  it('shares one budget across lookups, and stops starting new ones once it is spent', async () => {
    const { lines, logger } = capture();
    const record = [];
    await runHostedDnsDiagnostics({
      env: { MONGODB_URI: 'mongodb://u:p@a.example,b.example,c.example,d.example/db' },
      logger,
      resolver: slow(50, record), // each answer takes 50 ms, one after the other per host
      timeoutMs: 1_000,
      budgetMs: 120,
    });
    const startedByDeadline = record.length;
    const skipped = lines.filter((l) => l.skipped === true);
    expect(skipped.length).toBeGreaterThan(0);
    expect(skipped.every((l) => l.ok === false && l.code === 'DIAG_TIMEOUT')).toBe(true);
    expect(skipped.some((l) => l.ms === 0)).toBe(true);
    // Nothing is started after the run returns either, and it is not a full run (8 lookups).
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(record).toHaveLength(startedByDeadline);
    expect(startedByDeadline).toBeLessThan(8);
  });

  it('keeps at most one operating system lookup outstanding', async () => {
    const { lines, logger } = capture();
    const record = [];
    const base = resolver({ ...HEALTHY, lookup: 'hang' });
    const spy = { ...base, lookup: (host) => (record.push(host), base.lookup(host)) };
    await runHostedDnsDiagnostics({
      env: { MONGODB_URI: 'mongodb://u:p@a.example,b.example,c.example/db' },
      logger,
      resolver: spy,
      timeoutMs: 40,
      budgetMs: 1_000,
    });
    expect(record).toEqual(['a.example']);
    const lookups = lines.filter((l) => l.step === 'mongodb.lookup');
    expect(lookups.map((l) => l.skipped ?? false)).toEqual([false, true, true]);
    expect(lookups.every((l) => l.code === 'DIAG_TIMEOUT')).toBe(true);
  });

  it('does not start an operating system lookup for a host c-ares could not answer in time', async () => {
    const { lines, logger } = capture();
    const record = [];
    await runHostedDnsDiagnostics({
      env: { MONGODB_URI: 'mongodb://u:p@a.example/db' },
      logger,
      resolver: slow(Infinity, record),
      timeoutMs: 40,
      budgetMs: 1_000,
    });
    expect(record.map(([key]) => key)).toEqual(['resolve4']);
    expect(step(lines, 'mongodb.resolve4')).toMatchObject({ ok: false, code: 'DIAG_TIMEOUT' });
    expect(step(lines, 'mongodb.lookup')).toMatchObject({
      ok: false,
      code: 'DIAG_TIMEOUT',
      skipped: true,
    });
  });

  it('still tries the operating system lookup when DNS answered, even with "not found"', async () => {
    const { lines, logger } = capture();
    const record = [];
    const base = resolver({ resolve4: dnsError('ENOTFOUND'), lookup: dnsError('ENOTFOUND') });
    await runHostedDnsDiagnostics({
      env: { REDIS_URL: REDIS },
      logger,
      resolver: { ...base, lookup: (host) => (record.push(host), base.lookup(host)) },
    });
    expect(record).toEqual(['peaceful-oyster-1.upstash.io']);
    expect(step(lines, 'redis.lookup')).toMatchObject({ ok: false, code: 'ENOTFOUND' });
  });

  it.each(['ENOTFOUND', 'ENODATA', 'ESERVFAIL', 'ECONNREFUSED'])(
    'still tries the operating system lookup after a definitive %s',
    async (code) => {
      const { logger } = capture();
      const record = [];
      const base = resolver({ resolve4: dnsError(code), lookup: dnsError('ENOTFOUND') });
      await runHostedDnsDiagnostics({
        env: { REDIS_URL: REDIS },
        logger,
        resolver: { ...base, lookup: (host) => (record.push(host), base.lookup(host)) },
      });
      expect(record).toEqual(['peaceful-oyster-1.upstash.io']);
    },
  );

  it('never calls lookup() after c-ares gives up with ETIMEOUT, and says so without leaking', async () => {
    const { lines, logger } = capture();
    const lookup = vi.fn(() => Promise.resolve([{ address: '1.2.3.4' }]));
    const base = resolver({ ...HEALTHY, resolve4: dnsError('ETIMEOUT') });
    const result = await runHostedDnsDiagnostics({
      env: { REDIS_URL: REDIS, MONGODB_URI: ATLAS },
      logger,
      resolver: { ...base, lookup },
    });
    expect(lookup).not.toHaveBeenCalled();
    // Redis, and each discovered shard host: c-ares result kept, OS lookup reported as skipped.
    for (const name of ['redis', 'mongodb.shard']) {
      expect(
        lines.filter((l) => l.step === `${name}.resolve4`).every((l) => l.code === 'ETIMEOUT'),
      ).toBe(true);
      const skipped = lines.filter((l) => l.step === `${name}.lookup`);
      expect(skipped.length).toBeGreaterThan(0);
      for (const line of skipped) {
        expect(line).toMatchObject({ ok: false, code: 'DIAG_TIMEOUT', skipped: true, ms: 0 });
      }
    }
    expect(result.failures).toBe(2 + 2 * SHARDS.length); // each c-ares result and each skipped lookup
    // Neither the original error's text nor any connection-string data is in the output.
    const text = everything(lines);
    for (const forbidden of [
      'secret-host',
      'query failed',
      'RedisPw',
      'Sup3rSecret',
      'dbUser',
      'SECRETAPP',
      'appName',
      'rediss://',
      '@',
    ]) {
      expect(text, forbidden).not.toContain(forbidden);
    }
  });

  it('returning is not the lookup finishing: it is left in flight, and nothing piles on behind it', async () => {
    const { lines, logger } = capture();
    const calls = [];
    let release;
    let settled = false;
    const lookup = (host) => {
      calls.push(host);
      return new Promise((resolve) => {
        release = () => {
          settled = true;
          resolve([{ address: '1.2.3.4' }]);
        };
      });
    };
    await runHostedDnsDiagnostics({
      env: { MONGODB_URI: 'mongodb://u:p@a.example,b.example/db' },
      logger,
      resolver: { ...resolver(HEALTHY), lookup },
      timeoutMs: 40,
      budgetMs: 1_000,
    });
    // The diagnostic has returned, reporting the wait as over...
    expect(step(lines, 'done')).toBeDefined();
    expect(step(lines, 'mongodb.lookup')).toMatchObject({ ok: false, code: 'DIAG_TIMEOUT' });
    // ...but the lookup it started has NOT completed: nothing can cancel getaddrinfo...
    expect(settled).toBe(false);
    // ...so no second one was added behind it.
    expect(calls).toEqual(['a.example']);
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(true);
    expect(calls).toEqual(['a.example']);
  });

  it('clears every timer, whether lookups finish, fail or hang', async () => {
    vi.useFakeTimers();
    const { logger } = capture();
    for (const resolverUnderTest of [resolver(HEALTHY), slow(Infinity)]) {
      const run = maybeRunHostedDnsDiagnostics({
        source: { HOSTED_DNS_DIAGNOSTICS: 'true' },
        env: { REDIS_URL: REDIS, MONGODB_URI: ATLAS },
        logger,
        resolver: resolverUnderTest,
        timeoutMs: 1_000,
        budgetMs: 300,
      });
      await vi.advanceTimersByTimeAsync(2_000);
      await run;
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it('hands control back within the budget even if the run never ends', async () => {
    const started = Date.now();
    const result = await maybeRunHostedDnsDiagnostics({
      source: { HOSTED_DNS_DIAGNOSTICS: 'true' },
      env: { REDIS_URL: REDIS },
      // A logger that never lets a step finish: the guard in the caller must still fire.
      logger: { child: () => new Proxy({}, { get: () => () => new Promise(() => {}) }) },
      resolver: resolver(),
      budgetMs: 100,
    });
    expect(Date.now() - started).toBeLessThan(500);
    expect(result === null || typeof result === 'object').toBe(true);
  });

  it('normal startup proceeds once the budget is spent, and the real error is untouched', async () => {
    const original = new Error('the original MongoDB connection failure');
    const order = [];
    async function startup() {
      order.push('worker starting');
      await maybeRunHostedDnsDiagnostics({
        source: { HOSTED_DNS_DIAGNOSTICS: 'true' },
        env: { REDIS_URL: REDIS, MONGODB_URI: ATLAS },
        logger: capture().logger,
        resolver: slow(Infinity),
        timeoutMs: 10_000,
        budgetMs: 150,
      });
      order.push('connecting to MongoDB');
      throw original; // what mongoose.connect would reject with
    }
    const started = Date.now();
    await expect(startup()).rejects.toBe(original); // the same object, not a wrapper
    expect(Date.now() - started).toBeLessThan(500);
    expect(order).toEqual(['worker starting', 'connecting to MongoDB']);
  });

  it('adds nothing when disabled', async () => {
    const started = Date.now();
    const spy = slow(Infinity);
    expect(
      await maybeRunHostedDnsDiagnostics({
        source: {},
        env: { REDIS_URL: REDIS },
        logger: capture().logger,
        resolver: spy,
      }),
    ).toBeNull();
    expect(Date.now() - started).toBeLessThan(50);
  });
});
