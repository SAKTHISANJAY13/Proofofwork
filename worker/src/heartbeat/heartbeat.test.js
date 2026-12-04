import { describe, expect, it, vi } from 'vitest';
import { sandboxProbe } from './index.js';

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
