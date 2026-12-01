import { describe, expect, it } from 'vitest';
import { outputsMatch } from './compare.js';

const match = (actual, expected) => outputsMatch(Buffer.from(actual), Buffer.from(expected));

describe('comparison v1', () => {
  it.each([
    ['identical', '1 2 3\n', '1 2 3\n'],
    ['no final newline', '7', '7\n'],
    ['an extra final newline', '7\n', '7'],
    ['several empty lines at the end', '7\n\n\n\n', '7\n'],
    ['lines of spaces at the end', '7\n  \n\t\n', '7'],
    ['trailing spaces and tabs', 'a  \t\nb \n', 'a\nb\n'],
    ['Windows line ends', 'a\r\nb\r\n', 'a\nb\n'],
    ['other trailing blanks', 'a\v\f\r\n', 'a\n'],
    ['trailing blanks in the expected output', 'a\n', 'a   \r\n'],
    ['nothing at all', '', ''],
    ['only blank output against empty', ' \n\n', ''],
    ['text outside ASCII', 'héllo 世界\n', 'héllo 世界'],
  ])('accepts %s', (_name, actual, expected) => {
    expect(match(actual, expected)).toBe(true);
  });

  it.each([
    ['another answer', '8\n', '7\n'],
    ['leading space', ' 7\n', '7\n'],
    ['inner spacing', '1  2\n', '1 2\n'],
    ['a tab for a space', '1\t2\n', '1 2\n'],
    ['lines joined', '1 2\n', '1\n2\n'],
    ['an empty line in between', '1\n\n2\n', '1\n2\n'],
    ['an empty line first', '\n1\n', '1\n'],
    ['other letter case', 'Yes\n', 'YES\n'],
    ['another way of writing a number', '1.0\n', '1\n'],
    ['a missing line', '1\n', '1\n2\n'],
    ['an extra line', '1\n2\n3\n', '1\n2\n'],
    ['nothing against something', '', '0\n'],
    ['something against nothing', '0\n', ''],
    ['a null byte', '7\0\n', '7\n'],
    ['a non-breaking space', '7 \n', '7\n'],
    ['a byte order mark', '﻿7\n', '7\n'],
    ['CR as a line end', 'a\rb\n', 'a\nb\n'],
  ])('refuses %s', (_name, actual, expected) => {
    expect(match(actual, expected)).toBe(false);
  });

  it('compares bytes, not decoded text', () => {
    // Both would decode to the replacement character.
    expect(outputsMatch(Buffer.from([0xff]), Buffer.from([0xfe]))).toBe(false);
  });

  it('handles the largest output quickly', () => {
    const big = Buffer.from('1234567 \n'.repeat(450_000));
    const started = Date.now();
    expect(outputsMatch(big, Buffer.from('1234567\n'.repeat(450_000)))).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
