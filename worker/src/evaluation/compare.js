/**
 * Comparison "v1" (docs/submission-lifecycle.md, decision D5). Output matches when it
 * is byte for byte the expected output, after, on both sides:
 *
 *   1. splitting into lines at LF,
 *   2. removing spaces, tabs, CR, VT and FF from the end of each line,
 *   3. dropping empty lines at the end.
 *
 * So Windows line ends, trailing spaces and a missing or extra final newline don't
 * matter. Everything else does: leading and inner whitespace, empty lines between
 * others, letter case and how numbers are written.
 *
 * Changing these rules means a new name, recorded on every evaluation.
 */
export const COMPARISON = 'v1';

const LF = 0x0a;
const TRAILING = new Set([0x20, 0x09, 0x0d, 0x0b, 0x0c]);

/** The lines that count, as slices of the buffer (nothing is copied). */
function lines(buffer) {
  const result = [];
  let start = 0;
  for (let at = 0; at <= buffer.length; at += 1) {
    if (at !== buffer.length && buffer[at] !== LF) continue;
    let end = at;
    while (end > start && TRAILING.has(buffer[end - 1])) end -= 1;
    result.push(buffer.subarray(start, end));
    start = at + 1;
  }
  while (result.length > 0 && result.at(-1).length === 0) result.pop();
  return result;
}

/**
 * @param {Buffer} actual what the program printed
 * @param {Buffer} expected the test's expected output
 */
export function outputsMatch(actual, expected) {
  const a = lines(actual);
  const b = lines(expected);
  return a.length === b.length && a.every((line, i) => line.equals(b[i]));
}
