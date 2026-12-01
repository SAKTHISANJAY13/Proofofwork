import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordingLogger } from '../test/db.js';
import { SandboxError } from '../sandbox/index.js';
import { createSandboxHealth } from './health.js';

const gone = () => new SandboxError('SANDBOX_UNAVAILABLE', 'Docker didn’t answer: info');

let health;
afterEach(() => health?.stop());

function setup({ works = true, intervalMs = 10 } = {}) {
  const sandbox = { works };
  const attempt = vi.fn(async () => {
    if (!sandbox.works) throw gone();
  });
  const executor = { check: vi.fn(attempt), verify: vi.fn(attempt) };
  const { logger, lines } = recordingLogger();
  const changes = [];
  health = createSandboxHealth({ executor, logger, intervalMs });
  const start = () => health.start((usable) => changes.push(usable));
  return { sandbox, executor, changes, lines, start };
}

const until = (assertion) => vi.waitFor(assertion, { timeout: 2000, interval: 5 });

describe('the sandbox’s health', () => {
  it('is unusable until a full check has passed', async () => {
    const { executor, changes, start } = setup();
    expect(health.isHealthy()).toBe(false);
    expect(await health.ready()).toBe(false);
    expect(executor.verify).not.toHaveBeenCalled();

    start();
    await until(() => expect(changes).toEqual([true]));
    expect(await health.ready()).toBe(true);
  });

  it('stops checking once usable', async () => {
    const { executor, changes, start } = setup();
    start();
    await until(() => expect(changes).toEqual([true]));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(executor.check).toHaveBeenCalledOnce();
  });

  it('keeps trying while unusable, says so once, and recovers', async () => {
    const { sandbox, executor, changes, lines, start } = setup({ works: false });
    start();
    await until(() => expect(executor.check.mock.calls.length).toBeGreaterThan(3));
    expect(changes).toEqual([]);
    expect(lines.filter((l) => l.includes('evaluation is paused'))).toHaveLength(1);

    sandbox.works = true;
    await until(() => expect(changes).toEqual([true]));
  });

  it('notices before taking work that the sandbox is gone, and comes back', async () => {
    const { sandbox, changes, start } = setup();
    start();
    await until(() => expect(changes).toEqual([true]));
    sandbox.works = false;
    expect(await health.ready()).toBe(false);
    expect(changes).toEqual([true, false]);
    sandbox.works = true;
    await until(() => expect(changes).toEqual([true, false, true]));
  });

  it('counts a failure as a fault only if the full check passes afterwards', async () => {
    const { sandbox, executor, changes } = setup({ intervalMs: 60_000 });
    await health.probe();
    expect(await health.assess(new Error('the runner didn’t report'))).toBe(true);
    expect(executor.check).toHaveBeenCalledTimes(2);

    health.start((usable) => changes.push(usable));
    sandbox.works = false;
    expect(await health.assess(gone())).toBe(false);
    expect(health.isHealthy()).toBe(false);
    expect(changes).toEqual([false]);
  });

  it.each(['MongoNetworkError', 'MongoServerError', 'MongooseError', 'MongoServerSelectionError'])(
    'never counts a %s, whatever the sandbox does',
    async (name) => {
      const { executor } = setup();
      await health.probe();
      const err = Object.assign(new Error('database away'), { name });
      expect(await health.assess(err)).toBe(false);
      expect(executor.check).toHaveBeenCalledOnce();
    },
  );

  it('shares one check between callers', async () => {
    const { executor } = setup();
    await Promise.all([health.probe(), health.probe(), health.probe()]);
    expect(executor.check).toHaveBeenCalledOnce();
  });

  it('tells nobody anything after it is stopped', async () => {
    const { sandbox, changes, start } = setup({ works: false, intervalMs: 60_000 });
    start();
    await health.stop();
    sandbox.works = true;
    await health.probe();
    expect(changes).toEqual([]);
  });

  it('doesn’t wait for a check in progress when stopped, and counts no fault', async () => {
    const { executor, lines, start } = setup({ intervalMs: 60_000 });
    executor.check.mockImplementation(
      ({ signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
    );
    start();
    const assessed = health.assess(new Error('the runner didn’t report'));
    const began = Date.now();
    await health.stop();
    expect(await assessed).toBe(false);
    expect(Date.now() - began).toBeLessThan(1000);
    expect(lines.join('')).not.toContain('evaluation is paused');
  });
});
