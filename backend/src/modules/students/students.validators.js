import { z } from 'zod';
import { PROFILE_LIMITS } from '@proofwork/shared/constants';
import { LINK_HINTS, LINK_MAX, normalizeLink } from './links.js';

// Remove control characters (keep \n and \t only where multi-line text is allowed).
// Zero-width and line/paragraph separator characters, built from code points so the
// source file contains no invisible characters.
const INVISIBLE = [0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2028, 0x2029, 0xfeff]
  .map((c) => String.fromCodePoint(c))
  .join('');
const SINGLE_LINE_CONTROL = new RegExp(`[\\x00-\\x1F\\x7F-\\x9F${INVISIBLE}]`, 'g');
const MULTI_LINE_CONTROL = new RegExp(`[\\x00-\\x08\\x0B-\\x1F\\x7F-\\x9F${INVISIBLE}]`, 'g');

/** Optional free text: cleaned, trimmed; "" or null clears the field (→ null). */
function optionalText(max, { multiline = false, pattern, message } = {}) {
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

function link(kind) {
  return z
    .string()
    .max(LINK_MAX * 2)
    .nullable()
    .transform((v, ctx) => {
      if (v === null || v.trim() === '') return null;
      const normalized = normalizeLink(kind, v.trim());
      if (!normalized) {
        ctx.addIssue({ code: 'custom', message: LINK_HINTS[kind] });
        return z.NEVER;
      }
      return normalized;
    });
}

// City and/or country only (P4-6): letters, spaces and light punctuation, no digits,
// so street numbers and postal codes can't be entered.
const LOCATION = /^[\p{L}\p{M}][\p{L}\p{M} .,'’()-]*$/u;

const graduationYear = z
  .number()
  .int('Use a whole year, e.g. 2027.')
  .min(PROFILE_LIMITS.GRADUATION_YEAR_MIN, `Use a year from ${PROFILE_LIMITS.GRADUATION_YEAR_MIN}.`)
  .refine((y) => y <= new Date().getFullYear() + PROFILE_LIMITS.GRADUATION_YEAR_AHEAD, {
    message: `Use a year no more than ${PROFILE_LIMITS.GRADUATION_YEAR_AHEAD} years ahead.`,
  })
  .nullable();

const education = z
  .object({
    institution: optionalText(150),
    degree: optionalText(100),
    fieldOfStudy: optionalText(100),
    graduationYear,
  })
  .strict()
  .nullable()
  // An education entry with every field empty is the same as no entry.
  .transform((e) => (e && Object.values(e).some((v) => v !== null) ? e : null));

const links = z
  .object({ github: link('github'), linkedin: link('linkedin'), portfolio: link('portfolio') })
  .strict()
  .nullable()
  .transform((l) => l ?? { github: null, linkedin: null, portfolio: null });

/**
 * PATCH /students/me/profile. Every key optional; unknown keys (userId, visibility,
 * publicLink, email, status, evidenceStatus, …) are rejected. `education` and
 * `links` replace the whole section; null clears.
 */
export const updateProfileSchema = z
  .object({
    fullName: z
      .string()
      .max(200)
      .transform((v) => v.replace(SINGLE_LINE_CONTROL, '').replace(/\s+/g, ' ').trim())
      .pipe(z.string().min(2, 'Enter your full name.').max(100, 'Use at most 100 characters.')),
    headline: optionalText(120),
    bio: optionalText(2000, { multiline: true }),
    location: optionalText(100, {
      pattern: LOCATION,
      message: 'Use a city and/or country only, e.g. “Chennai, India”.',
    }),
    education,
    links,
  })
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to update.' });

/** PATCH /students/me/visibility. The public link has its own endpoints. */
export const updateVisibilitySchema = z.object({ discoverable: z.boolean() }).strict();

const objectId = z.string().regex(/^[a-f0-9]{24}$/, 'Invalid skill id.');

/** POST /students/me/skills. Only the skill id: a claim can never carry a status. */
export const claimSkillSchema = z.object({ skillId: objectId }).strict();
export const skillIdParams = z.object({ skillId: objectId }).strict();
