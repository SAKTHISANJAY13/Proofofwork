/**
 * The server's challenge rules, repeated for quick feedback. rules.parity.test.js
 * fails if they drift. The server decides.
 */
export const LIMITS = Object.freeze({
  TITLE_MIN: 3,
  TITLE_MAX: 120,
  SLUG_MAX: 80,
  STATEMENT_MAX: 20_000,
  SECTION_MAX: 5_000,
  EXPLANATION_MAX: 2_000,
  CHANGE_NOTE_MAX: 500,
  REFERENCE_MAX_BYTES: 64 * 1024,
  TIME_MS_MIN: 100,
  TIME_MS_MAX: 5_000,
  TIME_MS_DEFAULT: 1_000,
  MEMORY_MB_MIN: 16,
  MEMORY_MB_MAX: 512,
  MEMORY_MB_DEFAULT: 256,
  TOPICS_MAX: 5,
  TESTS_MAX: 50,
  PUBLIC_TESTS_MAX: 10,
  TEST_BYTES_MAX: 1024 * 1024,
  PUBLIC_TEST_BYTES_MAX: 16 * 1024,
  TOTAL_INPUT_BYTES_MAX: 20 * 1024 * 1024,
});

const encoder = new TextEncoder();
export const byteLength = (text) => encoder.encode(text).length;
/** Line endings as the server stores them. */
export const normalizeLines = (text) => text.replace(/\r\n?/g, '\n');

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
  return `${Math.round(bytes / (1024 * 102.4)) / 10} MB`;
}

// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL = /[\x00-\x08\x0B-\x1F\x7F-\x9F]/;

/** Test data and source code: the problem with it, or null. */
export function exactTextProblem(text, maxBytes, tooLarge) {
  const normalized = normalizeLines(text);
  if (FORBIDDEN_CONTROL.test(normalized)) return 'Remove control characters.';
  return byteLength(normalized) > maxBytes ? tooLarge : null;
}

const compact = (errors) => Object.fromEntries(Object.entries(errors).filter(([, v]) => v));

export function titleProblem(title) {
  const length = title.replace(/\s+/g, ' ').trim().length;
  if (length < LIMITS.TITLE_MIN) return `Use at least ${LIMITS.TITLE_MIN} characters.`;
  return length > LIMITS.TITLE_MAX ? `Use at most ${LIMITS.TITLE_MAX} characters.` : null;
}

export function slugProblem(slug) {
  if (slug.length > LIMITS.SLUG_MAX) return `Use at most ${LIMITS.SLUG_MAX} characters.`;
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
    ? null
    : 'Use lowercase letters, digits and single hyphens.';
}

function wholeNumberProblem(value, min, max) {
  const number = Number(value);
  const ok = String(value).trim() !== '' && Number.isInteger(number);
  return ok && number >= min && number <= max
    ? null
    : `Enter a whole number from ${min} to ${max}.`;
}

const tooLong = (value, max) =>
  value.trim().length > max ? `Use at most ${max} characters.` : null;

/** Field → problem for the draft form (empty when valid). */
export function validateDraft(form) {
  return compact({
    title: titleProblem(form.title),
    slug: slugProblem(form.slug),
    timeLimitMs: wholeNumberProblem(form.timeLimitMs, LIMITS.TIME_MS_MIN, LIMITS.TIME_MS_MAX),
    memoryLimitMb: wholeNumberProblem(
      form.memoryLimitMb,
      LIMITS.MEMORY_MB_MIN,
      LIMITS.MEMORY_MB_MAX,
    ),
    statement: tooLong(form.statement, LIMITS.STATEMENT_MAX),
    inputFormat: tooLong(form.inputFormat, LIMITS.SECTION_MAX),
    outputFormat: tooLong(form.outputFormat, LIMITS.SECTION_MAX),
    constraints: tooLong(form.constraints, LIMITS.SECTION_MAX),
    referenceSolution: exactTextProblem(
      form.referenceSolution,
      LIMITS.REFERENCE_MAX_BYTES,
      'Use at most 64 KB.',
    ),
  });
}

/** Field → problem for the test case form (empty when valid). */
export function validateTest({ visibility, input, expectedOutput, explanation }) {
  const isPublic = visibility === 'PUBLIC';
  const max = isPublic ? LIMITS.PUBLIC_TEST_BYTES_MAX : LIMITS.TEST_BYTES_MAX;
  const tooLarge = isPublic ? 'A public test case can be at most 16 KB.' : 'Use at most 1 MB.';
  return compact({
    input: exactTextProblem(input, max, tooLarge),
    expectedOutput: exactTextProblem(expectedOutput, max, tooLarge),
    explanation: isPublic ? tooLong(explanation, LIMITS.EXPLANATION_MAX) : null,
  });
}
