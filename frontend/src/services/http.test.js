import { describe, it, expect, vi } from 'vitest';
import { ApiError, http, sessionEvents, toApiError } from './http.js';
import {
  NETWORK_ERROR,
  fail,
  installFakeBackend,
  noContent,
  ok,
  setCsrfCookie,
} from '../test/fakeBackend.js';

describe('toApiError', () => {
  it('uses the backend error envelope when present', () => {
    const err = toApiError({
      response: {
        status: 404,
        data: { error: { code: 'NOT_FOUND', message: 'Nope', requestId: 'r1' } },
      },
    });
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, code: 'NOT_FOUND', message: 'Nope', requestId: 'r1' });
  });

  it('handles non-envelope HTTP errors and network failures', () => {
    expect(toApiError({ response: { status: 502, data: '<html>' } })).toMatchObject({
      status: 502,
      code: 'HTTP_ERROR',
    });
    expect(toApiError({ request: {} })).toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
  });

  it('is idempotent', () => {
    const e = new ApiError({ status: 1, code: 'X', message: 'm' });
    expect(toApiError(e)).toBe(e);
  });
});

describe('CSRF handling', () => {
  it('fetches a CSRF token first when none exists, then sends it as a header', async () => {
    const fake = installFakeBackend({
      'GET /auth/csrf': () => (setCsrfCookie('tok-1'), ok({ csrfToken: 'tok-1' })),
      'POST /auth/login': () => ok({ user: {} }),
    });
    await http.post('/auth/login', {});
    expect(fake.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /auth/csrf',
      'POST /auth/login',
    ]);
    expect(fake.calls[1].csrf).toBe('tok-1');
  });

  it('does not send the header on GET requests', async () => {
    setCsrfCookie('tok');
    const fake = installFakeBackend({ 'GET /x': () => ok({}) });
    await http.get('/x');
    expect(fake.calls[0].csrf).toBeUndefined();
  });

  it('on CSRF_INVALID, gets a fresh token and retries exactly once', async () => {
    setCsrfCookie('stale');
    let attempts = 0;
    const fake = installFakeBackend({
      'GET /auth/csrf': () => (setCsrfCookie('fresh'), ok({ csrfToken: 'fresh' })),
      'POST /auth/logout': (call) => (
        attempts++,
        call.csrf === 'fresh' ? noContent() : fail(403, 'CSRF_INVALID')
      ),
    });
    await expect(http.post('/auth/logout')).resolves.toBeTruthy();
    expect(attempts).toBe(2);
    expect(fake.count('GET /auth/csrf')).toBe(1);
  });

  it('gives up after one CSRF retry (no loops)', async () => {
    setCsrfCookie('x');
    const fake = installFakeBackend({
      'GET /auth/csrf': () => ok({}),
      'POST /auth/logout': () => fail(403, 'CSRF_INVALID'),
    });
    await expect(http.post('/auth/logout')).rejects.toMatchObject({ code: 'CSRF_INVALID' });
    expect(fake.count('POST /auth/logout')).toBe(2);
  });
});

describe('access-token refresh (W-04, W-06)', () => {
  it('W-04 three concurrent requests hitting TOKEN_EXPIRED trigger ONE refresh, then all are replayed', async () => {
    setCsrfCookie('tok');
    let fresh = false;
    const fake = installFakeBackend({
      'POST /auth/refresh': async () => {
        await new Promise((r) => setTimeout(r, 20));
        fresh = true;
        return noContent();
      },
      'GET /data/a': () => (fresh ? ok('a') : fail(401, 'TOKEN_EXPIRED')),
      'GET /data/b': () => (fresh ? ok('b') : fail(401, 'TOKEN_EXPIRED')),
      'GET /data/c': () => (fresh ? ok('c') : fail(401, 'TOKEN_EXPIRED')),
    });
    const results = await Promise.all(['a', 'b', 'c'].map((x) => http.get(`/data/${x}`)));
    expect(results.map((r) => r.data.data)).toEqual(['a', 'b', 'c']);
    expect(fake.count('POST /auth/refresh')).toBe(1);
  });

  it('W-06 a failed refresh ends the session (expired event) and rejects the request', async () => {
    setCsrfCookie('tok');
    installFakeBackend({
      'POST /auth/refresh': () => fail(401, 'REFRESH_INVALID'),
      'GET /data': () => fail(401, 'TOKEN_EXPIRED'),
    });
    const onExpired = vi.fn();
    sessionEvents.addEventListener('expired', onExpired);
    await expect(http.get('/data')).rejects.toMatchObject({ code: 'TOKEN_EXPIRED' });
    expect(onExpired).toHaveBeenCalledTimes(1);
    sessionEvents.removeEventListener('expired', onExpired);
  });

  it('a network failure during refresh does NOT sign the user out', async () => {
    setCsrfCookie('tok');
    installFakeBackend({
      'POST /auth/refresh': () => NETWORK_ERROR,
      'GET /data': () => fail(401, 'TOKEN_EXPIRED'),
    });
    const onExpired = vi.fn();
    sessionEvents.addEventListener('expired', onExpired);
    await expect(http.get('/data')).rejects.toBeTruthy();
    expect(onExpired).not.toHaveBeenCalled();
    sessionEvents.removeEventListener('expired', onExpired);
  });

  it('UNAUTHENTICATED (revoked session) signals expiry without trying to refresh', async () => {
    const fake = installFakeBackend({ 'GET /data': () => fail(401, 'UNAUTHENTICATED') });
    const onExpired = vi.fn();
    sessionEvents.addEventListener('expired', onExpired);
    await expect(http.get('/data')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(fake.count('POST /auth/refresh')).toBe(0);
    expect(onExpired).toHaveBeenCalledTimes(1);
    sessionEvents.removeEventListener('expired', onExpired);
  });

  it('auth endpoints never trigger refresh (wrong password on login stays a login error)', async () => {
    setCsrfCookie('tok');
    const fake = installFakeBackend({ 'POST /auth/login': () => fail(401, 'INVALID_CREDENTIALS') });
    await expect(http.post('/auth/login', {})).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
    expect(fake.count('POST /auth/refresh')).toBe(0);
  });
});
