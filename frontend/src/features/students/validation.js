/** Mirrors the server rules (students.validators.js). The server re-validates everything. */
import { validateFullName } from '../auth/validation.js';
import { LINK_HINTS, normalizeLink, withScheme } from './links.js';

export const LIMITS = Object.freeze({
  headline: 120,
  bio: 2000,
  location: 100,
  institution: 150,
  degree: 100,
  fieldOfStudy: 100,
});
export const YEAR_MIN = 1990;
export const yearMax = () => new Date().getFullYear() + 8;

const LOCATION = /^[\p{L}\p{M}][\p{L}\p{M} .,'’()-]*$/u;

const blankToNull = (v) => (v.trim() === '' ? null : v.trim());
const tooLong = (value, max) =>
  value.trim().length > max ? `Use at most ${max} characters.` : null;
const compact = (errors) => Object.fromEntries(Object.entries(errors).filter(([, v]) => v));

export function validateBasic(draft) {
  const location = draft.location.trim();
  return compact({
    fullName: validateFullName(draft.fullName),
    headline: tooLong(draft.headline, LIMITS.headline),
    bio: tooLong(draft.bio, LIMITS.bio),
    location:
      tooLong(draft.location, LIMITS.location) ??
      (location && !LOCATION.test(location)
        ? 'Use a city and/or country only, e.g. “Chennai, India”.'
        : null),
  });
}

/** Only the fields the student actually changed. Cleared optional fields become null. */
export function basicPayload(draft, baseline) {
  const changes = {};
  if (draft.fullName.trim() !== baseline.fullName) changes.fullName = draft.fullName.trim();
  for (const field of ['headline', 'bio', 'location']) {
    const next = blankToNull(draft[field]);
    if (next !== blankToNull(baseline[field])) changes[field] = next;
  }
  return Object.keys(changes).length ? changes : null;
}

export function validateEducation(draft) {
  const year = draft.graduationYear;
  return compact({
    institution: tooLong(draft.institution, LIMITS.institution),
    degree: tooLong(draft.degree, LIMITS.degree),
    fieldOfStudy: tooLong(draft.fieldOfStudy, LIMITS.fieldOfStudy),
    graduationYear:
      year && !(Number.isInteger(+year) && +year >= YEAR_MIN && +year <= yearMax())
        ? `Choose a year between ${YEAR_MIN} and ${yearMax()}.`
        : null,
  });
}

const educationValue = (d) => {
  const e = {
    institution: blankToNull(d.institution),
    degree: blankToNull(d.degree),
    fieldOfStudy: blankToNull(d.fieldOfStudy),
    graduationYear: d.graduationYear ? Number(d.graduationYear) : null,
  };
  return Object.values(e).some((v) => v !== null) ? e : null;
};

/** The single education entry is replaced as a whole; null removes it. */
export function educationPayload(draft, baseline) {
  const next = educationValue(draft);
  return JSON.stringify(next) === JSON.stringify(educationValue(baseline))
    ? null
    : { education: next };
}

export const LINK_KINDS = ['github', 'linkedin', 'portfolio'];

export function validateLinks(draft) {
  return compact(
    Object.fromEntries(
      LINK_KINDS.map((kind) => {
        const value = withScheme(draft[kind]);
        return [kind, value && !normalizeLink(kind, value) ? LINK_HINTS[kind] : null];
      }),
    ),
  );
}

const linksValue = (d) =>
  Object.fromEntries(
    LINK_KINDS.map((kind) => {
      const value = withScheme(d[kind]);
      return [kind, value ? (normalizeLink(kind, value) ?? value) : null];
    }),
  );

export function linksPayload(draft, baseline) {
  const next = linksValue(draft);
  return JSON.stringify(next) === JSON.stringify(linksValue(baseline)) ? null : { links: next };
}
