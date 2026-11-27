// @vitest-environment node
/**
 * The frontend repeats a few server rules for quick feedback. These tests import the
 * server's own code and fail if the two copies drift apart.
 */
import { describe, expect, it } from 'vitest';
import * as server from '../../../../backend/src/modules/students/links.js';
import {
  PROFILE_LIMITS,
  SKILL_CATEGORIES,
  SKILL_KIND,
} from '../../../../packages/shared/src/constants/index.js';
import { CATEGORY_ORDER, KIND_LABELS, MAX_CLAIMED_SKILLS } from '../skills/constants.js';
import { TOKEN_PATTERN } from '../publicProfile/useLinkToken.js';
import { PUBLIC_TOKEN_PATTERN } from '../../../../backend/src/modules/students/publicLink.js';
import * as client from './links.js';
import { YEAR_MIN, yearMax } from './validation.js';

const samples = [
  'https://github.com/ada',
  'https://www.github.com/ada/',
  'https://GITHUB.com/Ada',
  'http://github.com/ada',
  'https://gist.github.com/ada',
  'https://github.com./ada',
  'https://github.com:8443/ada',
  'https://github.com/ada/repo',
  'https://github.com/-bad-',
  'https://github.com/ada?tab=x',
  'https://github.com.evil.com/ada',
  'https://linkedin.com/in/ada_l',
  'https://www.linkedin.com/in/ada-lovelace/',
  'https://in.linkedin.com/in/ada',
  'https://www.linkedin.com:444/in/ada',
  'https://linkedin.com/company/acme',
  'https://ada.dev',
  'https://ada.dev:8443/x',
  'javascript:alert(1)',
  'data:text/html,x',
  'https://user:pass@ada.dev',
  'https://127.0.0.1/',
  'https://[::1]/',
  'https://localhost:3000',
  'https://intranet/',
  'https://ada.dev/ space',
  `https://ada.dev/${'a'.repeat(200)}`,
  'not a url',
  '',
];

describe('client rules match the server', () => {
  it.each(['github', 'linkedin', 'portfolio'])('%s link rules', (kind) => {
    for (const value of samples) {
      expect(client.normalizeLink(kind, value), value).toBe(server.normalizeLink(kind, value));
    }
    expect(client.LINK_HINTS[kind]).toBe(server.LINK_HINTS[kind]);
  });

  it('limits, years, categories, kinds and the link token format', () => {
    expect(client.LINK_MAX).toBe(server.LINK_MAX);
    expect(MAX_CLAIMED_SKILLS).toBe(PROFILE_LIMITS.MAX_CLAIMED_SKILLS);
    expect(YEAR_MIN).toBe(PROFILE_LIMITS.GRADUATION_YEAR_MIN);
    expect(yearMax()).toBe(new Date().getFullYear() + PROFILE_LIMITS.GRADUATION_YEAR_AHEAD);
    expect([...CATEGORY_ORDER]).toEqual([...SKILL_CATEGORIES]);
    expect(Object.keys(KIND_LABELS)).toEqual(Object.values(SKILL_KIND));
    expect(TOKEN_PATTERN.source).toBe(PUBLIC_TOKEN_PATTERN.source);
  });
});
