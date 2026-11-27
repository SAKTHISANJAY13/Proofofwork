import { describe, expect, it } from 'vitest';
import { signAccessToken, verifyAccessToken } from './jwt.js';
import { createCsrfToken, verifyCsrfToken } from './csrfToken.js';

const secret = 's'.repeat(40);
const now = new Date('2026-01-01T00:00:00Z');

describe('access tokens (U-01)', () => {
  const token = signAccessToken({ userId: 'u1', sessionId: 's1', role: 'STUDENT' }, secret, now);

  it('round-trips claims', () => {
    expect(verifyAccessToken(token, secret, now)).toEqual({
      ok: true,
      claims: { userId: 'u1', sessionId: 's1', role: 'STUDENT' },
    });
  });

  it('expires after exactly 15 minutes', () => {
    expect(verifyAccessToken(token, secret, new Date(+now + 14 * 60e3)).ok).toBe(true);
    expect(verifyAccessToken(token, secret, new Date(+now + 15 * 60e3 + 1000))).toEqual({
      ok: false,
      expired: true,
    });
  });

  it('ignoreExpiration still requires a valid signature', () => {
    const later = new Date(+now + 60 * 60e3);
    expect(verifyAccessToken(token, secret, later, { ignoreExpiration: true }).ok).toBe(true);
    expect(verifyAccessToken(token, 'w'.repeat(40), later, { ignoreExpiration: true }).ok).toBe(
      false,
    );
  });
});

describe('CSRF tokens (U-01)', () => {
  it('verifies only for the session it was issued for', () => {
    const t = createCsrfToken(secret, 'session-a');
    expect(verifyCsrfToken(secret, t, 'session-a')).toBe(true);
    expect(verifyCsrfToken(secret, t, 'session-b')).toBe(false);
    expect(verifyCsrfToken(secret, t, null)).toBe(false);
  });

  it('anonymous tokens verify only anonymously', () => {
    const t = createCsrfToken(secret, null);
    expect(verifyCsrfToken(secret, t, null)).toBe(true);
    expect(verifyCsrfToken(secret, t, 'session-a')).toBe(false);
  });

  it('rejects malformed and forged tokens', () => {
    for (const bad of ['', 'abc', 'a.b.c', '.sig', 'nonce.', undefined, null]) {
      expect(verifyCsrfToken(secret, bad, null)).toBe(false);
    }
    expect(verifyCsrfToken('o'.repeat(40), createCsrfToken(secret, null), null)).toBe(false);
  });
});
