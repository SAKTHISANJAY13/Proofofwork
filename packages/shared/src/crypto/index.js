import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/** 256-bit random token, URL-safe. Used for refresh tokens and email tokens. */
export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

/** SHA-256 hex digest. Tokens are stored only as this hash, never in raw form. */
export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * HMAC-SHA256 with a purpose label ("domain separation"), so one secret used for two
 * purposes can never produce the same output for both.
 */
export function hmac(secret, label, value) {
  return createHmac('sha256', secret).update(`${label}:`).update(value).digest('base64url');
}

/** Constant-time string comparison (avoids leaking how many characters matched). */
export function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/**
 * Authenticated encryption (AES-256-GCM) for secrets that must pass through Redis,
 * such as a raw email token inside a queued email job (Phase 3 decision E).
 * Output: base64url(iv ‖ authTag ‖ ciphertext). Tampering makes openSealed() throw.
 *
 * @param {Buffer} key 32 bytes
 */
export function seal(key, plaintext) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
}

/** @param {Buffer} key 32 bytes */
export function openSealed(key, sealed) {
  const raw = Buffer.from(sealed, 'base64url');
  if (raw.length < 29) throw new Error('Sealed payload too short');
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

/** Decode and length-check a base64 32-byte key from the environment. */
export function decodeKey32(base64) {
  const key = Buffer.from(base64, 'base64');
  if (key.length !== 32) throw new Error('Key must be exactly 32 bytes (base64-encoded)');
  return key;
}
