/**
 * `npm run test:scripts`. The hosted-demo files must agree with the code that reads
 * them. These tests prove the files are consistent and refuse what they should; they do
 * NOT prove the demo works on Vercel, Render, Atlas or Upstash (docs/hosted-demo.md §7).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseEnv as parseApiEnv } from '../backend/src/config/env.js';
import { parseEnv as parseWorkerEnv } from '../worker/src/config/env.js';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

/** The template with every placeholder replaced by something valid but obviously fake. */
function filledTemplate() {
  const secret = (seed) => `${seed}`.repeat(40).slice(0, 48);
  const values = {
    '<your-project>': 'proofwork-demo',
    '<db-user>': 'api',
    '<db-password>': 'dbpass-not-real',
    '<cluster>': 'cluster0.abcde',
    '<redis-password>': 'redispass-not-real',
    '<host>': 'eu1-example-12345',
    '<generate-32-bytes-base64>': Buffer.alloc(32, 7).toString('base64'),
  };
  const env = {};
  const secrets = ['a', 'b', 'c'];
  for (const line of read('./hosted.env.example').split('\n')) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2];
    for (const [placeholder, replacement] of Object.entries(values)) {
      value = value.replaceAll(placeholder, replacement);
    }
    if (value === '<generate>') value = secret(secrets.shift());
    env[match[1]] = value;
  }
  return env;
}

describe('deploy/hosted.env.example', () => {
  it('has no real-looking value: every secret is a placeholder', () => {
    const text = read('./hosted.env.example');
    for (const key of [
      'JWT_ACCESS_SECRET',
      'CSRF_SECRET',
      'TOKEN_HMAC_SECRET',
      'JOB_PAYLOAD_KEY',
    ]) {
      assert.match(text, new RegExp(`^${key}=<[^>]+>$`, 'm'));
    }
    assert.match(text, /^MONGODB_URI=.*<db-password>/m);
    assert.match(text, /^REDIS_URL=.*<redis-password>/m);
  });

  it('is accepted by the API and the worker in production once filled in', () => {
    const env = filledTemplate();
    const api = parseApiEnv(env);
    const worker = parseWorkerEnv(env);
    assert.equal(api.NODE_ENV, 'production');
    assert.equal(api.EMAIL_DELIVERY, 'disabled');
    assert.equal(api.AI_INSIGHTS_ENABLED, false);
    assert.equal(api.COOKIE_SECURE, true);
    assert.deepEqual(worker.WORKER_ROLES, ['jobs']);
    assert.equal(worker.EMAIL_TRANSPORT, 'none');
  });

  it('sets no sandbox, no email provider and no AI key', () => {
    const keys = Object.keys(filledTemplate());
    assert.deepEqual(
      keys.filter((key) => key.startsWith('SANDBOX_')),
      [],
    );
    assert.ok(!keys.includes('ANTHROPIC_API_KEY'));
  });

  it('would be refused if production safeguards were loosened', () => {
    const env = filledTemplate();
    const bad = [
      { COOKIE_SECURE: 'false' },
      { TRUST_PROXY: '0' },
      { FRONTEND_URL: 'http://proofwork-demo.vercel.app' },
      { REDIS_URL: 'redis://default:redispass-not-real@host.example:6379' },
      { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    ];
    for (const over of bad)
      assert.throws(() => parseApiEnv({ ...env, ...over }), Object.keys(over)[0]);
  });

  it('keeps the worker from evaluating code in production, even if asked', () => {
    const env = {
      ...filledTemplate(),
      WORKER_ROLES: 'execution',
      SANDBOX_DOCKER_SOCKET: '/x/docker.sock',
      SANDBOX_IMAGE: `sha256:${'a'.repeat(64)}`,
    };
    assert.throws(() => parseWorkerEnv(env), /local development only/);
  });
});

describe('Dockerfile', () => {
  const dockerfile = read('../Dockerfile');
  it('uses Node 26, production mode, an unprivileged user and the launcher', () => {
    assert.match(dockerfile, /^FROM node:26-slim AS deps$/m);
    assert.match(dockerfile, /^FROM node:26-slim$/m);
    assert.match(dockerfile, /^ENV NODE_ENV=production$/m);
    assert.match(dockerfile, /^USER node$/m);
    assert.match(dockerfile, /^CMD \["node", "deploy\/launcher\.mjs"\]$/m);
  });

  it('installs no development dependencies and has no sandbox, Docker or secrets', () => {
    assert.match(dockerfile, /npm ci --omit=dev/);
    const code = dockerfile
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    assert.doesNotMatch(code, /sandbox|docker\.sock|SANDBOX_|apt-get|\.env|SECRET|PASSWORD/i);
  });

  it('does not copy the frontend, tests tooling or real challenge content', () => {
    const copies = dockerfile.match(/^COPY .*$/gm).join('\n');
    assert.doesNotMatch(copies, /content|e2e/);
    assert.doesNotMatch(copies, /frontend (?!\S*package\.json)/);
  });
});

describe('.dockerignore', () => {
  const lines = read('../.dockerignore').split('\n');
  it('keeps environment files, git history and real content out of the build context', () => {
    for (const entry of [
      '.git',
      '**/.env',
      '**/.env.*',
      'content',
      '**/node_modules',
      'worker/sandbox',
      '**/*.test.js',
    ]) {
      assert.ok(lines.includes(entry), entry);
    }
  });
});

describe('frontend/vercel.json', () => {
  const config = JSON.parse(read('../frontend/vercel.json'));
  const [api, fallback] = config.rewrites;

  it('forwards /api to the API on the same path, so the browser stays on one origin', () => {
    assert.equal(api.source, '/api/:path*');
    assert.match(api.destination, /^https:\/\/[^/]+\/api\/:path\*$/);
  });

  it('serves the single-page app for every other path, but never for /api', () => {
    assert.equal(config.rewrites.length, 2);
    const pattern = new RegExp(`^${fallback.source}$`);
    for (const path of ['/', '/challenges/sum-two', '/p', '/student/dashboard']) {
      assert.ok(pattern.test(path), path);
    }
    for (const path of ['/api/auth/login', '/api/', '/api/health']) {
      assert.ok(!pattern.test(path), path);
    }
    assert.equal(fallback.destination, '/index.html');
  });

  it('adds no cookie, CORS or origin header: the app must stay same-origin', () => {
    const keys = (config.headers ?? []).flatMap((h) => h.headers.map((x) => x.key.toLowerCase()));
    assert.ok(keys.length > 0);
    for (const key of keys) assert.doesNotMatch(key, /^access-control-|^set-cookie$/);
  });

  it('points at the real Render API, and no placeholder remains', () => {
    assert.equal(api.destination, 'https://proofwork-api.onrender.com/api/:path*');
    assert.doesNotMatch(JSON.stringify(config), /REPLACE-WITH/);
  });
});
