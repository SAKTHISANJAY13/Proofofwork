import { z } from 'zod';
import { ORG_LIMITS, ORG_ROLES, ORG_STATUS } from '@proofwork/shared/constants';
import { emailAddress, objectIdString, optionalText, singleLine } from '../../lib/schemas.js';
import { URL_MAX, parseSafeHttpsUrl } from '../../lib/urls.js';

const WEBSITE_HINT = 'Use a full https:// address on a public domain';

const website = z
  .string()
  .max(URL_MAX * 2)
  .nullable()
  .transform((value, ctx) => {
    if (value === null || value.trim() === '') return null;
    const url = parseSafeHttpsUrl(value.trim());
    // The normalized form (punycode, escapes) can be longer than what was typed.
    if (!url || url.href.length > URL_MAX) {
      ctx.addIssue({ code: 'custom', message: WEBSITE_HINT });
      return z.NEVER;
    }
    return url.href;
  });

const name = singleLine({
  min: ORG_LIMITS.NAME_MIN,
  max: ORG_LIMITS.NAME_MAX,
  message: 'Enter the organization name.',
});
const description = optionalText(ORG_LIMITS.DESCRIPTION_MAX, { multiline: true });

/** POST /organizations. Status, slug, owner and review fields are never accepted. */
export const createOrganizationSchema = z
  .object({ name, website: website.optional(), description: description.optional() })
  .strict();

/** PATCH /organizations/:orgId. */
export const updateOrganizationSchema = z
  .object({ name, website, description })
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to update.' });

const orgId = objectIdString('Invalid organization id.');
export const orgIdParams = z.object({ orgId }).strict();

// ---- Members and invitations ----

export const memberParams = z
  .object({ orgId, userId: objectIdString('Invalid member id.') })
  .strict();
export const inviteParams = z
  .object({ orgId, inviteId: objectIdString('Invalid invitation id.') })
  .strict();

const role = z.enum(Object.values(ORG_ROLES));
export const changeRoleSchema = z.object({ role }).strict();
export const createInviteSchema = z.object({ email: emailAddress, role }).strict();
/** POST /invites/*: the token travels in the body, never in the URL (P5-5). */
export const inviteTokenSchema = z.object({ token: z.string().min(20).max(128) }).strict();

// ---- Admin review ----

export const adminOrgIdParams = z
  .object({ id: objectIdString('Invalid organization id.') })
  .strict();

export const adminListQuery = z
  .object({
    status: z.enum(Object.values(ORG_STATUS)).default(ORG_STATUS.PENDING),
    q: z.string().trim().max(ORG_LIMITS.NAME_MAX).optional(),
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

// The version of the organization the admin was looking at (P5-11).
const revision = z.number().int().min(1);
const reason = optionalText(ORG_LIMITS.REASON_MAX, { multiline: true }).refine(
  (value) => value !== null,
  'Give a reason.',
);

export const approveSchema = z.object({ revision }).strict();
export const rejectSchema = z.object({ revision, reason }).strict();
export const suspendSchema = z.object({ reason }).strict();
export const emptyBodySchema = z.object({}).strict();
