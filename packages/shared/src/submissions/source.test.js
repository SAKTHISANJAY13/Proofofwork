import { describe, expect, it } from 'vitest';
import { hashSource, sourceByteLength, sourceProblem } from './source.js';

describe('sourceProblem', () => {
  it.each([
    'int main() {}',
    '\tint main() {\r\n  return 0;\r\n}\n',
    '// café, 漢字, 🎉\nint main(){}',
    'x'.repeat(65_536),
  ])('accepts ordinary code (%#)', (source) => {
    expect(sourceProblem(source)).toBeNull();
  });

  it.each([
    [undefined, 'NOT_TEXT'],
    [42, 'NOT_TEXT'],
    [['int main(){}'], 'NOT_TEXT'],
    ['', 'EMPTY'],
    [' \r\n\t ', 'EMPTY'],
    ['x'.repeat(65_537), 'TOO_LARGE'],
    ['é'.repeat(32_769), 'TOO_LARGE'], // 32,769 characters, 65,538 bytes
    ['a\0b', 'INVALID_CHARACTERS'],
    ['a\u0007b', 'INVALID_CHARACTERS'],
    ['a\u000bb', 'INVALID_CHARACTERS'],
    ['a\u007fb', 'INVALID_CHARACTERS'],
    ['a\u0085b', 'INVALID_CHARACTERS'],
    ['a\ud800b', 'INVALID_CHARACTERS'],
    ['a\udc00', 'INVALID_CHARACTERS'],
  ])('refuses %j-like input as %s', (source, problem) => {
    expect(sourceProblem(source)).toBe(problem);
  });

  it('measures bytes, not characters, and hashes exactly', () => {
    expect(sourceByteLength('aé漢🎉')).toBe(1 + 2 + 3 + 4);
    expect(hashSource('a')).toMatch(/^[a-f0-9]{64}$/);
    expect(hashSource('a')).not.toBe(hashSource('a\n'));
  });
});
