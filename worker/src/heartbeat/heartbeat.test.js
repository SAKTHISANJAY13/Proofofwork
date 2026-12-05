import { describe, expect, it, vi } from 'vitest';
import { loopState, sandboxProbe } from './index.js';

describe('what a worker says about its sandbox', () => {
  it('says nothing without the execution role, and not-configured without a sandbox', async () => {
    expect(await sandboxProbe(['jobs'], undefined)()).toBeNull();
    expect(await sandboxProbe(['execution'], undefined)()).toBe('not-configured');
  });

  it('is ready only if the health check says so, in time', async () => {
    const health = { ready: vi.fn().mockResolvedValue(true) };
    expect(await sandboxProbe(['execution'], health)()).toBe('ready');
    health.ready.mockResolvedValue(false);
    expect(await sandboxProbe(['execution'], health)()).toBe('unavailable');
    health.ready.mockReturnValue(new Promise(() => {}));
    expect(await sandboxProbe(['execution'], health, 10)()).toBe('unavailable');
  });
});

describe('whether a loop is doing its work', () => {
  const state = (over) =>
    loopState({ lastSuccess: null, startedAt: 0, intervalMs: 15_000, now: 60_000, ...over });

  it('is starting, then ok, then failing once it stops finishing', () => {
    expect(state()).toBe('starting');
    expect(state({ lastSuccess: 50_000 })).toBe('ok');
    expect(state({ lastSuccess: 50_000, now: 351_000 })).toBe('failing');
    expect(state({ now: 301_000 })).toBe('failing');
  });

  it('allows three turns of a slow loop', () => {
    const slow = { lastSuccess: 1, intervalMs: 600_000 };
    expect(state({ ...slow, now: 1_700_000 })).toBe('ok');
    expect(state({ ...slow, now: 1_900_000 })).toBe('failing');
  });
});
