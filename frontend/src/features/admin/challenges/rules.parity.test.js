// @vitest-environment node
/**
 * The frontend repeats the challenge rules for quick feedback. These tests import the
 * server's own code and fail if the two copies drift apart.
 */
import { describe, expect, it } from 'vitest';
import {
  adminListQuery,
  editDraftSchema,
  testCaseSchema,
} from '../../../../../backend/src/modules/challenges/challenges.validators.js';
import {
  AUDIT_ACTIONS,
  CHALLENGE_LIMITS,
  CHALLENGE_STATUS,
  DIFFICULTY,
  LANGUAGES,
  TEST_VISIBILITY,
  VALIDATION_FAILURES,
} from '../../../../../packages/shared/src/constants/index.js';
import { CHALLENGE_STATUS_LABELS } from '../../../components/challengeStatus.js';
import { DIFFICULTY_LABELS } from '../../../components/difficulty.js';
import {
  LANGUAGE_LABELS,
  SEARCH_MAX,
  SLUG_PATTERN,
  TOPICS_MAX,
} from '../../challenges/constants.js';
import { HISTORY_ACTIONS, VALIDATION_REASONS, VISIBILITY_LABELS } from './labels.js';
import { LIMITS, validateDraft, validateTest } from './rules.js';

const keys = (object) => Object.keys(object).sort();
const values = (object) => Object.values(object).sort();

describe('challenge rules match the server', () => {
  it('limits', () => {
    for (const [name, value] of Object.entries(LIMITS)) {
      expect(value, name).toBe(CHALLENGE_LIMITS[name]);
    }
    expect(TOPICS_MAX).toBe(CHALLENGE_LIMITS.TOPICS_MAX);
  });

  it('names every value the server can send', () => {
    expect(keys(DIFFICULTY_LABELS)).toEqual(values(DIFFICULTY));
    expect(keys(CHALLENGE_STATUS_LABELS)).toEqual(values(CHALLENGE_STATUS));
    expect(keys(VISIBILITY_LABELS)).toEqual(values(TEST_VISIBILITY));
    expect(keys(LANGUAGE_LABELS)).toEqual([...LANGUAGES].sort());
    expect(Object.keys(VALIDATION_REASONS)).toEqual([...VALIDATION_FAILURES]);
    expect(HISTORY_ACTIONS.sort()).toEqual(
      values(AUDIT_ACTIONS).filter((a) => a.startsWith('CHALLENGE_')),
    );
  });

  it('search length', () => {
    expect(adminListQuery.safeParse({ q: 'x'.repeat(SEARCH_MAX) }).success).toBe(true);
    expect(adminListQuery.safeParse({ q: 'x'.repeat(SEARCH_MAX + 1) }).success).toBe(false);
  });

  it.each([
    'a',
    'two-sum',
    'a1-b2',
    'Two',
    'two--sum',
    '-two',
    'two-',
    'two_sum',
    'two sum',
    'é',
    'x'.repeat(80),
    'x'.repeat(81),
  ])('address %j', (slug) => {
    const server = editDraftSchema.safeParse({ revision: 1, slug }).success;
    const client = SLUG_PATTERN.test(slug) && slug.length <= LIMITS.SLUG_MAX;
    expect(client).toBe(server);
  });

  const form = {
    title: 'A title',
    slug: 'a-title',
    timeLimitMs: '1000',
    memoryLimitMb: '256',
    statement: '',
    inputFormat: '',
    outputFormat: '',
    constraints: '',
    referenceSolution: '',
  };
  const asRequest = (field, value) => {
    if (field === 'referenceSolution') {
      return { referenceSolution: { language: 'cpp17', sourceCode: value } };
    }
    return field.endsWith('Ms') || field.endsWith('Mb')
      ? { limits: { [field]: Number(value) } }
      : { [field]: value };
  };

  it.each([
    ['title', 'ab'],
    ['title', 'abc'],
    ['title', '  a   b  '],
    ['title', 'x'.repeat(120)],
    ['title', 'x'.repeat(121)],
    ['timeLimitMs', '99'],
    ['timeLimitMs', '100'],
    ['timeLimitMs', '5000'],
    ['timeLimitMs', '5001'],
    ['timeLimitMs', '100.5'],
    ['memoryLimitMb', '15'],
    ['memoryLimitMb', '512'],
    ['memoryLimitMb', '513'],
    ['statement', 'x'.repeat(20_000)],
    ['statement', 'x'.repeat(20_001)],
    ['constraints', 'x'.repeat(5_001)],
    ['referenceSolution', 'é'.repeat(32_768)],
    ['referenceSolution', 'é'.repeat(32_769)],
    ['referenceSolution', 'a\u0000'],
    ['referenceSolution', 'a\r\n\tb'],
  ])('draft %s', (field, value) => {
    const server = editDraftSchema.safeParse({ revision: 1, ...asRequest(field, value) }).success;
    const client = !validateDraft({ ...form, [field]: value })[field];
    expect(client).toBe(server);
  });

  const test = { visibility: 'HIDDEN', input: '', expectedOutput: '', explanation: '' };

  it.each([
    { input: 'x'.repeat(1024 * 1024) },
    { input: 'x'.repeat(1024 * 1024 + 1) },
    { input: 'é'.repeat(524_289) },
    { expectedOutput: 'a\u001B' },
    { expectedOutput: 'a\r\n\tb' },
    { visibility: 'PUBLIC', input: 'x'.repeat(16 * 1024) },
    { visibility: 'PUBLIC', expectedOutput: 'x'.repeat(16 * 1024 + 1) },
    { visibility: 'PUBLIC', explanation: 'x'.repeat(2001) },
    { visibility: 'PUBLIC', explanation: 'x'.repeat(2000) },
  ])('test case %#', (change) => {
    const candidate = { ...test, ...change };
    const { explanation, ...rest } = candidate;
    const server = testCaseSchema.safeParse({
      revision: 1,
      ...rest,
      ...(candidate.visibility === 'PUBLIC' && { explanation }),
    }).success;
    expect(Object.keys(validateTest(candidate)).length === 0).toBe(server);
  });
});
