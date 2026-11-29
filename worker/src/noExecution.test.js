import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Phase 7 boundary: nothing in the worker (or the code it shares) can compile, run,
 * interpret or judge a submission. Phase 8 changes these rules deliberately, inside
 * its own sandbox module.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

const runtimeFiles = (folder) =>
  readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)))
    .filter((file) => !file.endsWith('.test.js') && !file.includes('/test/'));

const read = (file) => readFileSync(join(ROOT, file), 'utf8');

const FORBIDDEN = [
  ['running processes', /child_process|execFile|execSync|spawnSync|\bspawn\(/],
  ['evaluating code', /\beval\s*\(|new Function\b|\bFunction\(/],
  ['virtual machines and threads', /['"](node:)?(vm|worker_threads|cluster|wasi|repl)['"]/],
  ['containers', /dockerode|docker\.sock|testcontainers/i],
  ['loading modules by computed path', /import\(\s*[^'"\s)]/],
];

const worker = runtimeFiles('worker/src');
const shared = runtimeFiles('packages/shared/src');

describe('the worker cannot execute or grade code', () => {
  it('is checking the real files', () => {
    expect(worker).toContain('worker/src/processors/evaluation.js');
    expect(worker).toContain('worker/src/index.js');
    expect(shared).toContain('packages/shared/src/submissions/index.js');
  });

  it.each(FORBIDDEN)('has nothing for %s', (_what, pattern) => {
    for (const file of [...worker, ...shared]) {
      expect(pattern.test(read(file)), file).toBe(false);
    }
  });

  it('depends only on queue, database, logging and validation libraries', () => {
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

  it('never loads source code, test cases or reference solutions', () => {
    for (const file of worker) {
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

  it('starts its consumers without an evaluation handler', () => {
    expect(read('worker/src/index.js')).toContain(
      'createQueueConsumers({ roles: env.WORKER_ROLES, env, logger })',
    );
    expect(read('worker/src/index.js')).not.toContain('evaluate');
  });
});
