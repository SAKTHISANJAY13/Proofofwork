import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorLogging, logErrorName } from './errorLogging.js';

afterEach(() => vi.restoreAllMocks());

describe('error logging', () => {
  it('writes the kind of error and nothing it carries', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new TypeError('secret note text');
    error.details = { token: 'secret' };
    logErrorName(error);
    expect(log.mock.calls).toEqual([['The page could not be shown:', 'TypeError']]);
  });

  it('replaces the default logging in production only', () => {
    expect(errorLogging(true).root.onCaughtError).toBe(logErrorName);
    expect(errorLogging(true).router.onError).toBe(logErrorName);
    expect(errorLogging(false)).toEqual({ root: {}, router: {} });
  });
});
