/**
 * Coordinates session refreshes so that, across ALL open tabs, only one refresh
 * request is in flight at a time.
 *
 * - Within a tab: concurrent callers share one promise (single flight).
 * - Across tabs: the Web Locks API serializes refreshes. A tab that waited for the
 *   lock checks whether another tab refreshed moments ago; if so, the shared cookie
 *   jar already holds fresh cookies and it skips its own refresh.
 *
 * The server's 10-second grace window (docs/auth-design.md) covers browsers without
 * Web Locks, where tabs may still refresh at the same moment.
 */
const LOCK_NAME = 'proofwork-session-refresh';
const LAST_REFRESH_KEY = 'proofwork:lastRefreshAt';
export const RECENT_REFRESH_MS = 5_000;

let inFlight = null;

/** @param {() => Promise<unknown>} doRefresh performs the actual POST /auth/refresh */
export function refreshSession(doRefresh) {
  inFlight ??= coordinated(doRefresh).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function coordinated(doRefresh) {
  const work = async () => {
    const last = Number(localStorage.getItem(LAST_REFRESH_KEY) ?? 0);
    if (Date.now() - last < RECENT_REFRESH_MS) return 'reused';
    await doRefresh();
    localStorage.setItem(LAST_REFRESH_KEY, String(Date.now()));
    return 'refreshed';
  };
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(LOCK_NAME, work);
  }
  return work();
}
