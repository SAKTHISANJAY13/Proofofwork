import { afterEach, describe, expect, it, vi } from 'vitest';
import { refreshSession } from './sessionRefresh.js';

/** A minimal Web Locks API: one holder at a time, FIFO. */
function installLocks() {
  let tail = Promise.resolve();
  const request = vi.fn((_name, fn) => {
    const run = tail.then(() => fn());
    tail = run.catch(() => {});
    return run;
  });
  vi.stubGlobal('navigator', { ...navigator, locks: { request } });
  return request;
}

afterEach(() => vi.unstubAllGlobals());

describe('cross-tab refresh coordination (W-05)', () => {
  it('uses the Web Locks API so only one tab refreshes at a time', async () => {
    const request = installLocks();
    const doRefresh = vi.fn(async () => {});
    await expect(refreshSession(doRefresh)).resolves.toBe('refreshed');
    expect(request).toHaveBeenCalledWith('proofwork-session-refresh', expect.any(Function));
    expect(doRefresh).toHaveBeenCalledTimes(1);
  });

  it('skips its own refresh if another tab refreshed moments ago', async () => {
    installLocks();
    localStorage.setItem('proofwork:lastRefreshAt', String(Date.now() - 1000)); // another tab, 1s ago
    const doRefresh = vi.fn(async () => {});
    await expect(refreshSession(doRefresh)).resolves.toBe('reused');
    expect(doRefresh).not.toHaveBeenCalled();
  });

  it('refreshes again once the other tab’s refresh is no longer recent', async () => {
    installLocks();
    localStorage.setItem('proofwork:lastRefreshAt', String(Date.now() - 60_000));
    const doRefresh = vi.fn(async () => {});
    await expect(refreshSession(doRefresh)).resolves.toBe('refreshed');
    expect(Number(localStorage.getItem('proofwork:lastRefreshAt'))).toBeGreaterThan(
      Date.now() - 1000,
    );
  });

  it('a tab waiting on the lock reuses the refresh another tab just completed', async () => {
    installLocks();
    // "Tab A" holds the lock and refreshes; "tab B" queues behind it.
    let releaseA;
    const tabA = navigator.locks.request('proofwork-session-refresh', async () => {
      await new Promise((r) => (releaseA = r));
      localStorage.setItem('proofwork:lastRefreshAt', String(Date.now()));
    });
    const doRefreshB = vi.fn(async () => {});
    const tabB = refreshSession(doRefreshB);
    await new Promise((r) => setTimeout(r, 5));
    releaseA();
    await tabA;
    await expect(tabB).resolves.toBe('reused');
    expect(doRefreshB).not.toHaveBeenCalled();
  });

  it('falls back to in-tab single flight without the Web Locks API', async () => {
    vi.stubGlobal('navigator', { ...navigator, locks: undefined });
    const doRefresh = vi.fn(() => new Promise((r) => setTimeout(r, 10)));
    await Promise.all([
      refreshSession(doRefresh),
      refreshSession(doRefresh),
      refreshSession(doRefresh),
    ]);
    expect(doRefresh).toHaveBeenCalledTimes(1);
  });

  it('does not record a refresh that failed', async () => {
    installLocks();
    await expect(
      refreshSession(async () => {
        throw new Error('401');
      }),
    ).rejects.toThrow();
    expect(localStorage.getItem('proofwork:lastRefreshAt')).toBeNull();
  });
});
