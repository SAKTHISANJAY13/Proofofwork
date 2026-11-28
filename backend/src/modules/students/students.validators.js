import { z } from 'zod';
import { PROFILE_LIMITS } from '@proofwork/shared/constants';
import { objectIdString, optionalText, singleLine } from '../../lib/schemas.js';
import { LINK_HINTS, LINK_MAX, normalizeLink } from './links.js';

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
    fullName: singleLine({ min: 2, max: 100, message: 'Enter your full name.' }),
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

const objectId = objectIdString('Invalid skill id.');

/** POST /students/me/skills. Only the skill id: a claim can never carry a status. */
export const claimSkillSchema = z.object({ skillId: objectId }).strict();
export const skillIdParams = z.object({ skillId: objectId }).strict();
