import { z } from 'zod';

/** Building blocks for request validation, shared by several modules. */

// Remove control characters (keep \n and \t only where multi-line text is allowed).
// Zero-width and line/paragraph separator characters, built from code points so the
// source file contains no invisible characters.
const INVISIBLE = [0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2028, 0x2029, 0xfeff]
  .map((c) => String.fromCodePoint(c))
  .join('');
const SINGLE_LINE_CONTROL = new RegExp(`[\\x00-\\x1F\\x7F-\\x9F${INVISIBLE}]`, 'g');
const MULTI_LINE_CONTROL = new RegExp(`[\\x00-\\x08\\x0B-\\x1F\\x7F-\\x9F${INVISIBLE}]`, 'g');

/** Optional free text: cleaned, trimmed; "" or null clears the field (→ null). */
export function optionalText(max, { multiline = false, pattern, message } = {}) {
  return z
    .string()
    .max(max * 2) // raw input guard before cleaning
    .nullable()
    .transform((v) => {
      if (v === null) return null;
      const cleaned = (multiline ? v.replace(/\r\n?/g, '\n') : v)
        .replace(multiline ? MULTI_LINE_CONTROL : SINGLE_LINE_CONTROL, '')
        .trim();
      return cleaned === '' ? null : cleaned;
    })
    .pipe(
      z
        .string()
        .max(max, `Use at most ${max} characters.`)
        .refine((v) => !pattern || pattern.test(v), message)
        .nullable(),
    );
}

/**
 * A required one-line value: invisible and control characters removed, whitespace
 * collapsed, then length checked. Safe to place in a plain-text email.
 */
export function singleLine({ min, max, message }) {
  return z
    .string()
    .max(max * 2) // raw input guard before cleaning
    .transform((v) => v.replace(SINGLE_LINE_CONTROL, '').replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(min, message).max(max, `Use at most ${max} characters.`));
}

/** An email address, trimmed and lowercased. */
export const emailAddress = z.string().trim().toLowerCase().pipe(z.email().max(254));

/** A MongoDB ObjectId in its hex form. */
export const objectIdString = (message = 'Invalid id.') =>
  z.string().regex(/^[a-f0-9]{24}$/, message);
