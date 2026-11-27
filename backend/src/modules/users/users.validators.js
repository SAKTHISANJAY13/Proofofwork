import { z } from 'zod';

export const deleteAccountSchema = z
  .object({ password: z.string().min(1).max(512), confirm: z.literal('DELETE') })
  .strict();
