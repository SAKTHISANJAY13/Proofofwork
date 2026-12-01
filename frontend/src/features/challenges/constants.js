// Mirrors server rules; rules.parity.test.js (admin/challenges) fails if they drift.
export const SEARCH_MAX = 80;
export const TOPICS_MAX = 5;
export const LANGUAGE_LABELS = Object.freeze({ cpp17: 'C++17' });
/** The most stack a program has, whatever the memory limit (P8-10). */
export const STACK_LIMIT_MB = 128;
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
