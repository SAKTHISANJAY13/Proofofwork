import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLoop } from './loop.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function recording({ duration = 0, fail = () => false } = {}) {
  const log = { started: 0, active: 0, mostAtOnce: 0, errors: [] };
  const loop = createLoop({
    intervalMs: 100,
    onError: (err) => log.errors.push(err.message),
    task: async () => {
      log.started += 1;
      log.active += 1;
      log.mostAtOnce = Math.max(log.mostAtOnce, log.active);
      await new Promise((resolve) => setTimeout(resolve, duration));
      log.active -= 1;
      if (fail(log.started)) throw new Error(`run ${log.started} failed`);
    },
  });
  return { loop, log };
}

describe('createLoop', () => {
  it('runs at once, then an interval after each run ends', async () => {
    const { loop, log } = recording();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(log.started).toBe(1);
    await vi.advanceTimersByTimeAsync(350);
    expect(log.started).toBe(4);
    await loop.stop();
  });

  it('never overlaps, however slow a run is', async () => {
    const { loop, log } = recording({ duration: 1000 });
    loop.start();
    loop.start(); // starting twice changes nothing
    await vi.advanceTimersByTimeAsync(3500);
    expect(log).toMatchObject({ started: 4, mostAtOnce: 1 });
    const stopped = loop.stop();
    await vi.advanceTimersByTimeAsync(1000);
    await stopped;
  });

  it('keeps running after a failure', async () => {
    const { loop, log } = recording({ fail: (run) => run === 1 });
    loop.start();
    await vi.advanceTimersByTimeAsync(250);
    expect(log.errors).toEqual(['run 1 failed']);
    expect(log.started).toBe(3);
    await loop.stop();
  });

  it('on stop waits for the current run and starts no other', async () => {
    const { loop, log } = recording({ duration: 500 });
    loop.start();
    await vi.advanceTimersByTimeAsync(200);
    let finished = false;
    const stopped = loop.stop().then(() => (finished = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    await stopped;
    expect(log.active).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(log.started).toBe(1);
  });
});
