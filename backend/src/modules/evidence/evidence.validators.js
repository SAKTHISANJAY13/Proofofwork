import { z } from 'zod';
import { slug } from '../challenges/challenges.validators.js';

export const skillParams = z.strictObject({ slug });

export const contributionsQuery = z.strictObject({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const noQuery = z.strictObject({});
