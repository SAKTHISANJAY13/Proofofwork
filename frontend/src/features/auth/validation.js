/**
 * Client-side checks for fast feedback. The server re-validates everything and is the
 * only authority (it also checks the common-password blocklist).
 */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

const length = (s) => [...s.normalize('NFKC')].length;

export function validateEmail(email) {
  if (!email.trim()) return 'Enter your email address.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'Enter a valid email address.';
  return null;
}

export function validateNewPassword(password) {
  if (!password) return 'Choose a password.';
  if (length(password) < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (length(password) > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  return null;
}

export function validateFullName(name) {
  const n = name.trim();
  if (n.length < 2) return 'Enter your full name.';
  if (n.length > 100) return 'Use at most 100 characters.';
  return null;
}

/** Drop null entries so `Object.keys(errors).length` means "has errors". */
export function compact(errors) {
  return Object.fromEntries(Object.entries(errors).filter(([, v]) => v));
}
