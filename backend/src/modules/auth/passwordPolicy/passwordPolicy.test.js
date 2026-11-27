import { describe, expect, it } from 'vitest';
import { blocklistSize, checkPassword } from './index.js';

describe('password policy (R4, Q4)', () => {
  it('enforces 12–128 characters', () => {
    expect(checkPassword('a'.repeat(11) + 'Z').ok).toBe(true); // 12
    expect(checkPassword('elevenchars').ok).toBe(false); // 11
    expect(checkPassword('x'.repeat(128)).ok).toBe(true);
    expect(checkPassword('x'.repeat(129)).ok).toBe(false);
  });

  it('counts Unicode characters, not bytes (passphrases with emoji are fine)', () => {
    const emoji = '🔐'.repeat(12); // 12 characters, 48 bytes
    expect(checkPassword(emoji).ok).toBe(true);
    expect(checkPassword('🔐'.repeat(11)).ok).toBe(false);
  });

  it('has no character-class rules', () => {
    expect(checkPassword('all lowercase words here').ok).toBe(true);
  });

  it('rejects blocklisted passwords case-insensitively', () => {
    expect(blocklistSize).toBe(1000);
    expect(checkPassword('1qaz2wsx3edc')).toMatchObject({ ok: false });
    expect(checkPassword('1QAZ2WSX3EDC')).toMatchObject({ ok: false });
  });

  it('rejects the email address or its local part', () => {
    expect(
      checkPassword('jane.doe.dev@example.com', { email: 'jane.doe.dev@example.com' }).ok,
    ).toBe(false);
    expect(
      checkPassword('JANE.DOE.DEVELOPER', { email: 'jane.doe.developer@example.com' }).ok,
    ).toBe(false);
  });

  it('normalizes with NFKC (full-width characters count like their ASCII forms)', () => {
    // "１ｑａｚ２ｗｓｘ３ｅｄｃ" (full-width) normalizes to a blocklisted entry
    expect(checkPassword('１ｑａｚ２ｗｓｘ３ｅｄｃ').ok).toBe(false);
  });

  it('is deterministic', () => {
    const results = Array.from({ length: 3 }, () => checkPassword('some passphrase here'));
    expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
  });
});
