import { z } from 'zod';
import { SELF_REGISTRATION_ROLES } from '@proofwork/shared/constants';

// Shape checks only. The password policy (length after normalization, blocklist,
// email check) runs in the service and returns WEAK_PASSWORD. The 512 cap here just
// stops oversized input before it reaches Argon2.
const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const password = z.string().min(1).max(512);
const token = z.string().min(20).max(128);

export const registerSchema = z
  .object({
    email,
    password,
    fullName: z.string().trim().min(2).max(100),
    role: z.enum(SELF_REGISTRATION_ROLES),
  })
  .strict();

export const loginSchema = z.object({ email, password }).strict();
export const tokenSchema = z.object({ token }).strict();
export const forgotPasswordSchema = z.object({ email }).strict();
export const resetPasswordSchema = z.object({ token, newPassword: password }).strict();
export const changePasswordSchema = z
  .object({ currentPassword: password, newPassword: password })
  .strict();
