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

  it('organization notices need exactly a recipient and an organization', () => {
    const orgId = 'abcdefabcdefabcdefabcdef';
    for (const template of ['ORG_APPROVED', 'ORG_REJECTED']) {
      expect(emailJobSchema.safeParse({ template, userId, orgId }).success).toBe(true);
      expect(emailJobSchema.safeParse({ template, userId }).success).toBe(false);
      expect(emailJobSchema.safeParse({ template, userId, orgId, sealedToken: 'x' }).success).toBe(
        false,
      );
      expect(emailJobSchema.safeParse({ template, userId, orgId, name: 'Acme' }).success).toBe(
        false,
      );
    }
    // Account emails can't carry an organization.
    expect(emailJobSchema.safeParse({ template: 'PASSWORD_CHANGED', userId, orgId }).success).toBe(
      false,
    );
  });

  it('an invitation names the invitation and a sealed token, never an address', () => {
    const job = { template: 'ORG_INVITE', inviteId: userId, sealedToken: 'x' };
    expect(emailJobSchema.safeParse(job).success).toBe(true);
    for (const bad of [
      { ...job, sealedToken: undefined },
      { ...job, inviteId: undefined },
      { ...job, userId },
      { ...job, email: 'a@b.c' },
      { ...job, token: 'plain' },
    ]) {
      expect(emailJobSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('rejects unknown templates', () => {
    expect(emailJobSchema.safeParse({ template: 'NOPE', userId }).success).toBe(false);
  });
});
