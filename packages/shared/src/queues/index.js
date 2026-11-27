import { z } from 'zod';

/** Queue names. One definition so producer (API) and consumer (worker) can't drift. */
export const QUEUES = Object.freeze({ EMAIL: 'email' });

export const EMAIL_TEMPLATES = Object.freeze({
  VERIFY_EMAIL: 'VERIFY_EMAIL',
  ACCOUNT_EXISTS: 'ACCOUNT_EXISTS',
  RESET_PASSWORD: 'RESET_PASSWORD',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
});

const TOKEN_TEMPLATES = new Set([EMAIL_TEMPLATES.VERIFY_EMAIL, EMAIL_TEMPLATES.RESET_PASSWORD]);

/**
 * Email job payload. Carries no email address and no plaintext token:
 * the worker looks the address up by userId, and token links carry only an
 * AES-GCM sealed token (decision E).
 */
export const emailJobSchema = z
  .object({
    template: z.enum(Object.values(EMAIL_TEMPLATES)),
    userId: z.string().regex(/^[a-f0-9]{24}$/),
    sealedToken: z.string().min(1).optional(),
  })
  .strict()
  .refine((job) => TOKEN_TEMPLATES.has(job.template) === Boolean(job.sealedToken), {
    message: 'sealedToken is required for token emails and forbidden otherwise',
  });

/** BullMQ job options for email: retry, and never keep job data after it finishes. */
export const EMAIL_JOB_OPTIONS = Object.freeze({
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
  removeOnFail: true,
});
