import { describe, expect, it } from 'vitest';
import { escapeRegExp, normalizeKey, slugify } from './index.js';

describe('normalizeKey', () => {
  it('ignores case, surrounding and repeated whitespace', () => {
    for (const v of ['Dynamic Programming', '  dynamic   programming ', 'DYNAMIC\tPROGRAMMING']) {
      expect(normalizeKey(v)).toBe('dynamic programming');
    }
  });

  it('applies NFKC (full-width characters match ASCII)', () => {
    expect(normalizeKey('ＤＰ')).toBe('dp');
  });

  it('handles null/undefined', () => {
    expect(normalizeKey(undefined)).toBe('');
  });
});

describe('slugify', () => {
  it.each([
    ['Two Pointers & Sliding Window', 'two-pointers-sliding-window'],
    ['C++', 'cpp'],
    ['C#', 'csharp'],
    ['Node.js', 'nodejs'],
    ['  Dynamic   Programming ', 'dynamic-programming'],
    ['Café Systems', 'cafe-systems'],
  ])('%s → %s', (input, expected) => expect(slugify(input)).toBe(expected));

  it('keeps C and C++ distinct', () => {
    expect(slugify('C')).not.toBe(slugify('C++'));
  });
});

describe('escapeRegExp', () => {
  it('neutralizes regex metacharacters', () => {
    const re = new RegExp(`^${escapeRegExp('.*(a+)[b]?')}`);
    expect(re.test('.*(a+)[b]?x')).toBe(true);
    expect(re.test('anything')).toBe(false);
  });
});
