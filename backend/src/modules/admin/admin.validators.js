import { z } from 'zod';
import {
  ADMIN_LIMITS,
  AUDIT_ACTIONS,
  AUDIT_TARGET_TYPES,
  ROLES,
  USER_STATUS,
} from '@proofwork/shared/constants';
import { objectIdString, optionalText } from '../../lib/schemas.js';

const cursor = z.string().max(500).optional();
const limit = z.coerce
  .number()
  .int()
  .min(1)
  .max(ADMIN_LIMITS.PAGE_MAX)
  .default(ADMIN_LIMITS.PAGE_DEFAULT);

export const userListQuery = z
  .object({
    q: z.string().trim().max(ADMIN_LIMITS.SEARCH_MAX).optional(),
    role: z.enum(Object.values(ROLES)).optional(),
    status: z.enum(Object.values(USER_STATUS)).optional(),
    cursor,
    limit,
  })
  .strict();

export const userIdParams = z.object({ id: objectIdString('Invalid user id.') }).strict();

export const suspendUserSchema = z
  .object({
    reason: optionalText(ADMIN_LIMITS.REASON_MAX, { multiline: true }).refine(
      (value) => value !== null,
      'Give a reason.',
    ),
  })
  .strict();

export const emptyBodySchema = z.object({}).strict();
export const noQuerySchema = z.object({}).strict();

export const auditListQuery = z
  .object({
    action: z.enum(Object.values(AUDIT_ACTIONS)).optional(),
    targetType: z.enum(Object.values(AUDIT_TARGET_TYPES)).optional(),
    targetId: objectIdString('Invalid target id.').optional(),
    cursor,
    limit,
  })
  .strict();
