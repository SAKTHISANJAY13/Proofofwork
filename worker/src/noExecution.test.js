import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseEnv } from './config/env.js';

/**
 * Where code can run (hard rule 1, docs/execution-security.md). Student code is
 * compiled and run only inside the sandbox VM:
 *
 *   - no runtime code anywhere starts a process or evaluates code;
 *   - only `worker/src/sandbox/` talks to Docker;
 *   - only the evaluation and validation code reads what was sent and the test data;
 *   - the API has no way to any of it.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

const runtimeFiles = (folder) =>
  readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(js|jsx|mjs|cjs)$/.test(entry.name))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)))
    .filter((file) => !/\.test\.jsx?$/.test(file) && !file.includes('/test/'));

const read = (file) => readFileSync(join(ROOT, file), 'utf8');

const worker = runtimeFiles('worker/src');
const shared = runtimeFiles('packages/shared/src');
const api = runtimeFiles('backend/src');

const FORBIDDEN = [
  ['running processes', /child_process|execFile|execSync|spawnSync|\bspawn\(/],
  ['evaluating code', /\beval\s*\(|new Function\b|\bFunction\(/],
  ['virtual machines and threads', /['"](node:)?(vm|worker_threads|cluster|wasi|repl)['"]/],
  ['other container clients', /dockerode|testcontainers/i],
  ['loading modules by computed path', /import\(\s*[^'"\s)]/],
];

const outside = (files, ...folders) =>
  files.filter((file) => !folders.some((folder) => file.startsWith(folder)));

describe('code runs only in the sandbox', () => {
  it('is checking the real files', () => {
    expect(worker).toContain('worker/src/sandbox/engine.js');
    expect(worker).toContain('worker/src/evaluation/evaluator.js');
    expect(worker).toContain('worker/src/index.js');
    expect(shared).toContain('packages/shared/src/submissions/index.js');
    expect(api).toContain('backend/src/app.js');
  });

  it.each(FORBIDDEN)('nothing in the product has anything for %s', (_what, pattern) => {
    for (const file of [...worker, ...shared, ...api]) {
      expect(pattern.test(read(file)), file).toBe(false);
    }
  });

  it('only the sandbox module speaks to a socket or to Docker', () => {
    for (const file of [...outside(worker, 'worker/src/sandbox/'), ...shared, ...api]) {
      const text = read(file);
      expect(text, file).not.toMatch(/['"](node:)?(net|https?|dgram|tls)['"]/);
      expect(text, file).not.toMatch(/sandbox\/engine|createEngine|\/containers\/|docker\.sock/);
    }
  });

  it('the sandbox module needs nothing but Node and the queue-free basics', () => {
    const imports = worker
      .filter((file) => file.startsWith('worker/src/sandbox/'))
      .flatMap((file) => [...read(file).matchAll(/from '([^']+)'/g)].map((m) => m[1]));
    expect([...new Set(imports.filter((from) => !from.startsWith('./')))].sort()).toEqual([
      'node:crypto',
      'node:http',
      'zod',
    ]);
  });

  it('the API imports nothing of the worker', () => {
    for (const file of api) {
      expect(read(file), file).not.toMatch(/@proofwork\/worker|worker\/src|\.\.\/worker/);
    }
    expect(JSON.parse(read('backend/package.json')).dependencies).not.toHaveProperty(
      '@proofwork/worker',
    );
  });

  it('the worker depends only on queue, database, logging and validation libraries', () => {
    const { dependencies } = JSON.parse(read('worker/package.json'));
    expect(Object.keys(dependencies).sort()).toEqual([
      '@proofwork/shared',
      'bullmq',
      'dotenv',
      'ioredis',
      'mongoose',
      'pino',
      'zod',
    ]);
  });

  it('only grading and validation read source code, test data or solutions', () => {
    const readers = ['worker/src/evaluation/', 'worker/src/validation/'];
    for (const file of outside(worker, ...readers)) {
      expect(read(file), file).not.toMatch(
        /sourceCode|ChallengeTestCase|ChallengeVersion|referenceSolution|expectedOutput/,
      );
    }
  });

  it('never imports test code, so no scripted handler can reach the product', () => {
    for (const file of [...worker, ...shared]) {
      expect(read(file), file).not.toMatch(/from\s+['"][^'"]*(\/test\/|\.test\.js)/);
    }
  });

  it('gets a handler only from the grading runtime, built only with a sandbox', () => {
    const index = read('worker/src/index.js');
    expect(index).toMatch(/env\.WORKER_ROLES\.includes\('execution'\) && env\.SANDBOX_IMAGE/);
    expect(index).not.toMatch(/evaluate\s*:/);
  });

  describe('the sandbox settings', () => {
    const settings = {
      NODE_ENV: 'development',
      WORKER_ROLES: 'execution',
      REDIS_URL: 'redis://localhost:6379',
      MONGODB_URI: 'mongodb://localhost:27017/x',
      SANDBOX_DOCKER_SOCKET: '/home/me/.lima/proofwork-sandbox/sock/docker.sock',
      SANDBOX_IMAGE: `sha256:${'a'.repeat(64)}`,
    };

    it('are accepted for development', () => {
      expect(parseEnv(settings).SANDBOX_IMAGE).toBe(settings.SANDBOX_IMAGE);
    });

    it('are refused in production', () => {
      expect(() => parseEnv({ ...settings, NODE_ENV: 'production' })).toThrow(
        /local development only/,
      );
    });

    it.each(['SANDBOX_DOCKER_SOCKET', 'SANDBOX_IMAGE', 'REDIS_URL', 'MONGODB_URI'])(
      'need %s',
      (key) => {
        expect(() => parseEnv({ ...settings, [key]: undefined })).toThrow(new RegExp(key));
      },
    );

    it.each([
      ['a tag', { SANDBOX_IMAGE: 'proofwork-sandbox:latest' }],
      ['a short id', { SANDBOX_IMAGE: 'sha256:abc' }],
      ['a web address', { SANDBOX_DOCKER_SOCKET: 'tcp://localhost:2375' }],
    ])('refuse %s', (_name, over) => {
      expect(() => parseEnv({ ...settings, ...over })).toThrow(/SANDBOX_/);
    });

    it('are not needed without them: nothing is evaluated', () => {
      const env = parseEnv({ NODE_ENV: 'development', WORKER_ROLES: 'execution' });
      expect(env.SANDBOX_IMAGE).toBeUndefined();
    });
  });
});
