import argon2 from 'argon2';

// OWASP-recommended Argon2id parameters (19 MiB memory, 2 iterations, 1 lane).
const OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
});

/** NFKC normalization so visually identical passwords (e.g. full-width digits) match. */
export function normalizePassword(password) {
  return password.normalize('NFKC');
}

export function hashPassword(password) {
  return argon2.hash(normalizePassword(password), OPTIONS);
}

/** Never throws: a malformed hash simply fails verification. */
export async function verifyPassword(hash, password) {
  try {
    return await argon2.verify(hash, normalizePassword(password));
  } catch {
    return false;
  }
}

/** True when a stored hash used older/weaker parameters and should be re-hashed. */
export function needsRehash(hash) {
  return argon2.needsRehash(hash, OPTIONS);
}

let dummyHash;
/**
 * Spend the same time as a real verification when the email is unknown, so login
 * response timing does not reveal which emails are registered.
 */
export async function burnPasswordCheck(password) {
  dummyHash ??= hashPassword('proofwork-timing-equalizer-password');
  await verifyPassword(await dummyHash, password);
  return false;
}
