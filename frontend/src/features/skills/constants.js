// Mirrors packages/shared constants; constants.test.js fails if they drift apart.
export const MAX_CLAIMED_SKILLS = 30;
export const SEARCH_MAX_LENGTH = 50;

export const KIND_LABELS = Object.freeze({
  LANGUAGE: 'Programming language',
  UMBRELLA: 'Core area',
  TOPIC: 'Topic',
  CLAIM_ONLY: 'Not yet assessable',
});

export const CATEGORY_ORDER = Object.freeze([
  'Languages',
  'Algorithms & Data Structures',
  'CS Fundamentals',
  'Web Development',
  'Databases',
  'Tools',
]);
