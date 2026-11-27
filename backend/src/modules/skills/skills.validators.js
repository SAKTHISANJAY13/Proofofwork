import { z } from 'zod';
import { SKILL_CATEGORIES, SKILL_KIND } from '@proofwork/shared/constants';

export const searchSkillsQuery = z
  .object({
    q: z.string().max(50).optional(),
    category: z.enum(SKILL_CATEGORIES).optional(),
    kind: z.enum(Object.values(SKILL_KIND)).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();
