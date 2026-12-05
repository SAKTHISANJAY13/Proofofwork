import { z } from 'zod';

export const noQuery = z.object({}).strict();

export const generateBody = z
  .object({
    // Agreeing and confirming adulthood go together (A4, A5).
    consent: z
      .object({ version: z.string().max(20), adult: z.literal(true) })
      .strict()
      .optional(),
  })
  .strict();
