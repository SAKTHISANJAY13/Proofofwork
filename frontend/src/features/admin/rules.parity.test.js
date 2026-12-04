import { describe, expect, it } from 'vitest';
import * as server from '../../../../packages/shared/src/constants/index.js';
import { ADMIN_LIMITS } from './limits.js';
import { AUDIT_LABELS, ROLE_LABELS, TARGET_LABELS } from './labels.js';

describe('the admin pages follow the server', () => {
  it('uses the same limits', () => {
    for (const [name, value] of Object.entries(ADMIN_LIMITS)) {
      expect(server.ADMIN_LIMITS[name], name).toBe(value);
    }
  });

  it('has a label for every audit action, target type and role', () => {
    expect(Object.keys(AUDIT_LABELS).sort()).toEqual(Object.values(server.AUDIT_ACTIONS).sort());
    expect(Object.keys(TARGET_LABELS).sort()).toEqual(
      Object.values(server.AUDIT_TARGET_TYPES).sort(),
    );
    expect(Object.keys(ROLE_LABELS).sort()).toEqual(Object.values(server.ROLES).sort());
  });
});
