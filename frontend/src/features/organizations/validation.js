/**
 * Mirrors the server rules (organizations.validators.js) for quick feedback. The
 * server re-validates everything; rules.parity.test.js keeps the two in step.
 */
import { compact, validateEmail } from '../auth/validation.js';
import { normalizeLink, withScheme } from '../students/links.js';

export const ORG_LIMITS = Object.freeze({
  NAME_MIN: 2,
  NAME_MAX: 120,
  DESCRIPTION_MAX: 2000,
  REASON_MAX: 500,
});

export const WEBSITE_HINT = 'Use a full https:// address on a public domain';

export function validateName(value) {
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length < ORG_LIMITS.NAME_MIN) return 'Enter the organization name.';
  if (name.length > ORG_LIMITS.NAME_MAX) return `Use at most ${ORG_LIMITS.NAME_MAX} characters.`;
  return null;
}

/** An organization website follows the same safety rules as a portfolio link. */
function validateWebsite(value) {
  const address = withScheme(value);
  return address && !normalizeLink('portfolio', address) ? WEBSITE_HINT : null;
}

function validateDescription(value) {
  return value.trim().length > ORG_LIMITS.DESCRIPTION_MAX
    ? `Use at most ${ORG_LIMITS.DESCRIPTION_MAX} characters.`
    : null;
}

/** Checks only the fields present in the draft. */
export function validateOrganization(draft) {
  return compact({
    name: 'name' in draft ? validateName(draft.name) : null,
    website: 'website' in draft ? validateWebsite(draft.website) : null,
    description: 'description' in draft ? validateDescription(draft.description) : null,
  });
}

const websiteValue = (value) => {
  const address = withScheme(value);
  return address ? (normalizeLink('portfolio', address) ?? address) : null;
};
const textValue = (value) => value.trim() || null;

const FIELD_VALUES = {
  name: (value) => value.trim(),
  website: websiteValue,
  description: textValue,
};

/** The body for creating an organization: empty optional fields are left out. */
export function createPayload(draft) {
  return Object.fromEntries(
    Object.entries(FIELD_VALUES)
      .map(([field, value]) => [field, value(draft[field])])
      .filter(([, value]) => value !== null),
  );
}

/** Only the allowed fields that changed; null when there is nothing to save. */
export function changedFields(draft, baseline, allowed) {
  const changes = {};
  for (const field of allowed) {
    const value = FIELD_VALUES[field](draft[field]);
    if (value !== FIELD_VALUES[field](baseline[field])) changes[field] = value;
  }
  return Object.keys(changes).length ? changes : null;
}

export function validateInviteEmail(value) {
  return validateEmail(value);
}

export function validateReason(value) {
  const reason = value.trim();
  if (!reason) return 'Give a reason.';
  return reason.length > ORG_LIMITS.REASON_MAX
    ? `Use at most ${ORG_LIMITS.REASON_MAX} characters.`
    : null;
}
