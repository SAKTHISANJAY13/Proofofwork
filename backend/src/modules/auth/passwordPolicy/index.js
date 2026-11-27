import { readFileSync } from 'node:fs';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

// Loaded once at startup from the committed file. No network access at runtime.
const BLOCKLIST = new Set(
  readFileSync(new URL('./common-passwords.txt', import.meta.url), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean),
);

/**
 * Password policy (R4, Q4): 12–128 characters (Unicode code points, after NFKC),
 * no character-class rules, not a common password, not the user's email.
 * Deterministic and pure: same input, same answer.
 *
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkPassword(password, { email } = {}) {
  const normalized = password.normalize('NFKC');
  const length = [...normalized].length;
  if (length < PASSWORD_MIN_LENGTH) {
    return { ok: false, reason: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.` };
  }
  if (length > PASSWORD_MAX_LENGTH) {
    return { ok: false, reason: `Password must be at most ${PASSWORD_MAX_LENGTH} characters.` };
  }
  const lower = normalized.toLowerCase();
  if (BLOCKLIST.has(lower)) {
    return { ok: false, reason: 'This password is too common. Try a longer passphrase.' };
  }
  if (email) {
    const e = email.toLowerCase();
    if (lower === e || lower === e.split('@')[0]) {
      return { ok: false, reason: 'Password must not be your email address.' };
    }
  }
  return { ok: true };
}

export const blocklistSize = BLOCKLIST.size;
