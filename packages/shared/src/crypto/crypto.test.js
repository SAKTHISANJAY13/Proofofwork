import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { hmac, openSealed, randomToken, safeEqual, seal, sha256, decodeKey32 } from './index.js';

describe('crypto helpers', () => {
  it('randomToken is 256-bit and URL-safe', () => {
    const t = randomToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(t);
  });

  it('sha256 is deterministic hex', () => {
    expect(sha256('abc')).toBe(sha256('abc'));
    expect(sha256('abc')).toMatch(/^[a-f0-9]{64}$/);
  });

  it('hmac separates purposes by label', () => {
    expect(hmac('k', 'a', 'x')).toBe(hmac('k', 'a', 'x'));
    expect(hmac('k', 'a', 'x')).not.toBe(hmac('k', 'b', 'x'));
    expect(hmac('k', 'a', 'x')).not.toBe(hmac('k2', 'a', 'x'));
  });

  it('safeEqual compares correctly, including different lengths', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });

  it('seal/openSealed round-trips and uses a fresh IV each time', () => {
    const key = randomBytes(32);
    const a = seal(key, 'secret-token');
    expect(seal(key, 'secret-token')).not.toBe(a);
    expect(a).not.toContain('secret-token');
    expect(openSealed(key, a)).toBe('secret-token');
  });

  it('openSealed rejects tampering and wrong keys', () => {
    const key = randomBytes(32);
    const sealed = Buffer.from(seal(key, 'secret-token'), 'base64url');
    sealed[sealed.length - 1] ^= 1;
    expect(() => openSealed(key, sealed.toString('base64url'))).toThrow();
    expect(() => openSealed(randomBytes(32), seal(key, 'x'))).toThrow();
  });

  it('decodeKey32 enforces 32 bytes', () => {
    expect(decodeKey32(randomBytes(32).toString('base64'))).toHaveLength(32);
    expect(() => decodeKey32(randomBytes(16).toString('base64'))).toThrow();
  });
});
