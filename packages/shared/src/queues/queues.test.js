import { describe, it, expect } from 'vitest';
import { emailJobSchema } from './index.js';

const userId = '0123456789abcdef01234567';

describe('emailJobSchema', () => {
  it('requires sealedToken for token emails', () => {
    expect(emailJobSchema.safeParse({ template: 'VERIFY_EMAIL', userId }).success).toBe(false);
    expect(
      emailJobSchema.safeParse({ template: 'VERIFY_EMAIL', userId, sealedToken: 'x' }).success,
    ).toBe(true);
  });

  it('forbids sealedToken for notice emails', () => {
    expect(emailJobSchema.safeParse({ template: 'PASSWORD_CHANGED', userId }).success).toBe(true);
    expect(
      emailJobSchema.safeParse({ template: 'PASSWORD_CHANGED', userId, sealedToken: 'x' }).success,
    ).toBe(false);
  });

  it('rejects unknown fields such as a plaintext email or token', () => {
    expect(
      emailJobSchema.safeParse({ template: 'PASSWORD_CHANGED', userId, email: 'a@b.c' }).success,
    ).toBe(false);
  });
});
