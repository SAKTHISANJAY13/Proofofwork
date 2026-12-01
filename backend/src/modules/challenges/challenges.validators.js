import { z } from 'zod';
import {
  CHALLENGE_LIMITS as LIMITS,
  CHALLENGE_STATUS,
  DIFFICULTY,
  LANGUAGES,
  TEST_VISIBILITY,
} from '@proofwork/shared/constants';
import { objectIdString, optionalText, singleLine } from '../../lib/schemas.js';

/** Request shapes for challenges. Zod error messages never repeat the value sent. */

const bytes = (text) => Buffer.byteLength(text, 'utf8');
const difficulty = z.enum(Object.values(DIFFICULTY));
export const slug = z
  .string()
  .max(LIMITS.SLUG_MAX)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits and single hyphens.');

const title = singleLine({
  min: LIMITS.TITLE_MIN,
  max: LIMITS.TITLE_MAX,
  message: `Use at least ${LIMITS.TITLE_MIN} characters.`,
});
/** A Markdown section; "" means not written yet (publishing requires it). */
const section = (max) => optionalText(max, { multiline: true }).transform((value) => value ?? '');

/**
 * Test data and source code are compared or compiled byte for byte, so nothing is
 * trimmed or removed: line endings become "\n", and other control characters are
 * refused.
 */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL = /[\x00-\x08\x0B-\x1F\x7F-\x9F]/;
const exactText = (maxBytes, tooLarge) =>
  z
    .string()
    .max(maxBytes * 2) // raw guard: CRLF can double the length before normalizing
    .transform((value) => value.replace(/\r\n?/g, '\n'))
    .refine((value) => !FORBIDDEN_CONTROL.test(value), 'Remove control characters.')
    .refine((value) => bytes(value) <= maxBytes, tooLarge);

const testData = exactText(LIMITS.TEST_BYTES_MAX, 'Use at most 1 MB.');

const topicIds = z
  .array(objectIdString('Invalid skill id.'))
  .max(LIMITS.TOPICS_MAX, `Choose at most ${LIMITS.TOPICS_MAX} topics.`)
  .refine((ids) => new Set(ids).size === ids.length, 'Each topic can be chosen once.');

const limits = z
  .object({
    timeLimitMs: z.number().int().min(LIMITS.TIME_MS_MIN).max(LIMITS.TIME_MS_MAX),
    memoryLimitMb: z.number().int().min(LIMITS.MEMORY_MB_MIN).max(LIMITS.MEMORY_MB_MAX),
  })
  .partial()
  .strict();

const languages = z
  .array(z.enum(LANGUAGES))
  .min(1, 'Choose at least one language.')
  .refine((list) => new Set(list).size === list.length, 'Each language can be chosen once.');

const referenceSolution = z
  .object({
    language: z.enum(LANGUAGES),
    sourceCode: exactText(LIMITS.REFERENCE_MAX_BYTES, 'Use at most 64 KB.'),
  })
  .strict()
  .nullable();

const content = {
  title,
  slug,
  difficulty,
  statement: section(LIMITS.STATEMENT_MAX),
  inputFormat: section(LIMITS.SECTION_MAX),
  outputFormat: section(LIMITS.SECTION_MAX),
  constraints: section(LIMITS.SECTION_MAX),
  topicIds,
  limits,
  languages,
  referenceSolution,
};

const revision = z.number().int().min(1);
const optionalContent = z.object(content).partial().shape;

/** POST /admin/challenges. Status, version and skill tags beyond topics are never accepted. */
export const createChallengeSchema = z.object({ ...optionalContent, title, difficulty }).strict();

/** PATCH /admin/challenges/:id/draft. */
export const editDraftSchema = z
  .object({ ...optionalContent, revision })
  .strict()
  .refine((body) => Object.keys(body).length > 1, { message: 'Nothing to update.' });

export const revisionSchema = z.object({ revision }).strict();
export const emptySchema = z.strictObject({});

export const publishSchema = z
  .object({
    revision,
    changeNote: optionalText(LIMITS.CHANGE_NOTE_MAX, { multiline: true }).optional(),
  })
  .strict();

/** One test case: the whole of it, for both adding and replacing. */
export const testCaseSchema = z
  .object({
    revision,
    visibility: z.enum(Object.values(TEST_VISIBILITY)),
    input: testData,
    expectedOutput: testData,
    explanation: optionalText(LIMITS.EXPLANATION_MAX, { multiline: true }).optional(),
  })
  .strict()
  .superRefine((test, ctx) => {
    const issue = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (test.visibility === TEST_VISIBILITY.PUBLIC) {
      // Public cases are shown on the challenge page.
      for (const field of ['input', 'expectedOutput']) {
        if (bytes(test[field]) > LIMITS.PUBLIC_TEST_BYTES_MAX) {
          issue(field, 'A public test case can be at most 16 KB.');
        }
      }
    } else if (test.explanation) {
      issue('explanation', 'Only public test cases have an explanation.');
    }
  });

export const testOrderSchema = z
  .object({
    revision,
    testIds: z.array(objectIdString('Invalid test id.')).max(LIMITS.TESTS_MAX),
  })
  .strict();

const challengeId = objectIdString('Invalid challenge id.');
const testId = objectIdString('Invalid test id.');
const versionNumber = z.coerce.number().int().min(1).max(100_000);

export const challengeParams = z.object({ id: challengeId }).strict();
export const draftTestParams = z.object({ id: challengeId, testId }).strict();
export const versionParams = z.object({ id: challengeId, number: versionNumber }).strict();
export const versionTestParams = z
  .object({ id: challengeId, number: versionNumber, testId })
  .strict();

/** ?skill=a&skill=b: a repeated parameter arrives as an array, a single one as a string. */
const skillSlugs = z.preprocess(
  (value) => (value === undefined ? undefined : [value].flat()),
  z.array(slug).max(LIMITS.TOPICS_MAX).optional(),
);

/** Filters shared by the admin list and the student explorer. */
export const listFilters = {
  q: z.string().max(80).optional(),
  difficulty: difficulty.optional(),
  skill: skillSlugs,
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
};

export const adminListQuery = z
  .object({ ...listFilters, status: z.enum(Object.values(CHALLENGE_STATUS)).optional() })
  .strict();

// ---- Students ----

export const challengeSlugParams = z.object({ slug }).strict();
/** The explorer: published challenges only, so there is no status filter. */
export const studentListQuery = z.object(listFilters).strict();
