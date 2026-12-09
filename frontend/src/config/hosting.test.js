import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestTimeoutMs } from './hosting.js';

afterEach(() => vi.unstubAllEnvs());

describe('request timeout', () => {
  it('waits long enough for a sleeping free-tier API on the hosted demo, under the rewrite limit', () => {
    vi.stubEnv('VITE_CODE_EXECUTION', 'disabled');
    expect(requestTimeoutMs()).toBe(75_000);
    expect(requestTimeoutMs()).toBeLessThan(120_000);
  });

  it('stays at 15 seconds everywhere else', () => {
    vi.stubEnv('VITE_CODE_EXECUTION', 'enabled');
    expect(requestTimeoutMs()).toBe(15_000);
  });
});
