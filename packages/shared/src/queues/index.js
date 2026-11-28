import { z } from 'zod';

/** Queue names. One definition so producer (API) and consumer (worker) can't drift. */
export const QUEUES = Object.freeze({ EMAIL: 'email' });

export const EMAIL_TEMPLATES = Object.freeze({
  VERIFY_EMAIL: 'VERIFY_EMAIL',
  ACCOUNT_EXISTS: 'ACCOUNT_EXISTS',
  RESET_PASSWORD: 'RESET_PASSWORD',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  ORG_APPROVED: 'ORG_APPROVED',
  ORG_REJECTED: 'ORG_REJECTED',
  ORG_INVITE: 'ORG_INVITE',
});

const objectId = z.string().regex(/^[a-f0-9]{24}$/);
const sealedToken = z.string().min(1);

/**
 * Email job payload: one strict shape per kind of email, so a field that doesn't
 * belong (an address, a plaintext token) is rejected. No payload carries an email
 * address or a plaintext token: the worker looks the address up by id, and token
 * links carry only an AES-GCM sealed token (decision E).
 */
export const emailJobSchema = z.discriminatedUnion('template', [
  z.strictObject({
    template: z.enum([EMAIL_TEMPLATES.VERIFY_EMAIL, EMAIL_TEMPLATES.RESET_PASSWORD]),
    userId: objectId,
    sealedToken,
  }),
  z.strictObject({
    template: z.enum([EMAIL_TEMPLATES.ACCOUNT_EXISTS, EMAIL_TEMPLATES.PASSWORD_CHANGED]),
    userId: objectId,
  }),
  z.strictObject({
    template: z.enum([EMAIL_TEMPLATES.ORG_APPROVED, EMAIL_TEMPLATES.ORG_REJECTED]),
    userId: objectId,
    orgId: objectId,
  }),
  // The recipient may have no account yet, so the job names the invitation instead.
  z.strictObject({
    template: z.literal(EMAIL_TEMPLATES.ORG_INVITE),
    inviteId: objectId,
    sealedToken,
  }),
]);

/** BullMQ job options for email: retry, and never keep job data after it finishes. */
export const EMAIL_JOB_OPTIONS = Object.freeze({
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
  removeOnFail: true,
});
