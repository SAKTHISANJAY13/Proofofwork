/** Containers are gone afterwards, however the work ended. Real Docker. */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { compileRequest, runRequest } from '../../src/execution/limits.js';
import { containersLeft, engine, realSandbox } from './sandbox.js';

let sandbox;
let sleeper;
beforeAll(async () => {
  sandbox = (await realSandbox()).sandbox;
  const source = Buffer.from('#include <unistd.h>\nint main() { for (;;) pause(); }\n');
  sleeper = (await sandbox.run(compileRequest(source))).stdout;
  expect(sleeper.length).toBeGreaterThan(0);
});

const limits = { timeLimitMs: 5000, memoryLimitMb: 64 };
const longRun = () => runRequest({ binary: sleeper, input: Buffer.alloc(0), limits });
const running = async () =>
  (await engine.listContainers('io.proofwork.sandbox=1')).filter((c) => c.State === 'running');

describe('removal', () => {
  it('leaves nothing after a normal run', async () => {
    await sandbox.run(
      runRequest({
        binary: sleeper,
        input: Buffer.alloc(0),
        limits: { ...limits, timeLimitMs: 100 },
      }),
    );
    expect(await containersLeft()).toBe(0);
  });

  it('leaves nothing when told to stop during a run', async () => {
    const controller = new AbortController();
    const run = sandbox.run(longRun(), { signal: controller.signal });
    await vi.waitFor(async () => expect(await running()).toHaveLength(1), { timeout: 10_000 });
    const began = Date.now();
    controller.abort(new Error('SHUTDOWN'));
    await expect(run).rejects.toThrow('SHUTDOWN');
    expect(Date.now() - began).toBeLessThan(5000);
    expect(await containersLeft()).toBe(0);
  });

  it('leaves nothing after a job whose input the program never reads', async () => {
    const input = Buffer.alloc(1024 * 1024, 'x');
    await sandbox.run(
      runRequest({ binary: sleeper, input, limits: { ...limits, timeLimitMs: 100 } }),
    );
    expect(await containersLeft()).toBe(0);
  });

  it('removes what a killed worker left, once its time is over', async () => {
    // A separate process starts a long run and is killed outright.
    const script = fileURLToPath(new URL('./abandon.js', import.meta.url));
    const child = spawn(process.execPath, [script], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    child.stdin.end(sleeper);
    await new Promise((resolve) => child.stdout.once('data', resolve));
    await vi.waitFor(async () => expect(await running()).toHaveLength(1), { timeout: 10_000 });
    child.kill('SIGKILL');
    await new Promise((resolve) => child.once('exit', resolve));

    expect(await containersLeft()).toBe(1);
    expect(await sandbox.removeExpired()).toBe(0); // not yet

    const later = await realSandbox({ clock: { now: () => new Date(Date.now() + 10 * 60_000) } });
    expect(await later.sandbox.removeExpired()).toBe(1);
    expect(await containersLeft()).toBe(0);
  });
});
