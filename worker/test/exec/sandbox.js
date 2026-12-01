/**
 * The real sandbox for the `exec` tests: they need the VM (`npm run sandbox:up`) and
 * the image (`npm run sandbox:build`), and fail without them — a control that wasn't
 * exercised isn't reported as passing.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { expect } from 'vitest';
import { createExecutor } from '../../src/execution/executor.js';
import { createEngine } from '../../src/sandbox/engine.js';
import { createSandbox } from '../../src/sandbox/index.js';
import { VM, socketPath } from './paths.js';

export { VM, socketPath };

const clock = { now: () => new Date() };
export const engine = createEngine({ socketPath });

export async function realSandbox({ clock: custom = clock } = {}) {
  const wanted = process.env.SANDBOX_IMAGE || 'proofwork-sandbox:build';
  const image = await engine.inspectImage(wanted);
  if (!image) throw new Error('The sandbox image isn’t there: npm run sandbox:build');
  const sandbox = createSandbox({ socketPath, imageId: image.Id, clock: custom });
  await sandbox.verify();
  return { sandbox, executor: createExecutor({ sandbox }), imageId: image.Id };
}

/** Compile one of worker/test/attacks, once per file. */
export function attacks(executor) {
  const built = new Map();
  async function binary(name) {
    if (!built.has(name)) {
      const path = new URL(`../attacks/${name}.cpp`, import.meta.url);
      const result = await executor.compile(await readFile(path));
      expect(result.diagnostics, name).toBeUndefined();
      built.set(name, result.binary);
    }
    return built.get(name);
  }
  return async function run(name, input = '', limits = {}) {
    const result = await executor.run({
      binary: await binary(name),
      input: Buffer.from(input),
      limits: { timeLimitMs: 1000, memoryLimitMb: 256, ...limits },
    });
    return { ...result, out: result.stdout?.toString() ?? '' };
  };
}

/** Sandbox containers that still exist, in any state. */
export const containersLeft = async () =>
  (await engine.listContainers('io.proofwork.sandbox=1')).length;

/** A command inside the VM, for checks that can't be made through Docker. */
export const inVm = (script) =>
  new Promise((resolve, reject) => {
    execFile(
      'limactl',
      ['shell', '--workdir=/', VM, '--', 'sh', '-c', script],
      { timeout: 120_000 },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    );
  });
