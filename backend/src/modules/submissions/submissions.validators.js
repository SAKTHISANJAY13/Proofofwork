import { z } from 'zod';
import { LANGUAGES, SUBMISSION_LIMITS as LIMITS } from '@proofwork/shared/constants';
import { sourceProblem } from '@proofwork/shared/submissions';
import { objectIdString } from '../../lib/schemas.js';
import { slug } from '../challenges/challenges.validators.js';

/** Request shapes for submissions. No message ever repeats what was sent. */

const SOURCE_MESSAGES = Object.freeze({
  NOT_TEXT: 'Send your source code as text.',
  EMPTY: 'Write some code before submitting.',
  TOO_LARGE: 'Source code must be 64 KB or smaller.',
  INVALID_CHARACTERS: 'Remove control characters and invalid text from your code.',
});

/** Accepted exactly as sent: nothing is trimmed or converted. */
const sourceCode = z.custom().superRefine((value, ctx) => {
  const problem = sourceProblem(value);
  if (problem) ctx.addIssue({ code: 'custom', message: SOURCE_MESSAGES[problem] });
});

export const createSubmissionSchema = z.strictObject({
  challenge: slug,
  // The version the student read. A number only; "1" is refused.
  version: z.number().int().min(1).max(1_000_000),
  language: z.enum(LANGUAGES),
  sourceCode,
  // Chosen by the client for each new attempt, repeated when it resends one.
  requestId: z.uuid('Send a UUID.').toLowerCase(),
});

export const submissionParams = z.strictObject({ id: objectIdString('Invalid submission id.') });

export const historyQuery = z.strictObject({
  challenge: slug.optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.PAGE_MAX).default(LIMITS.PAGE_DEFAULT),
});

/** Retrying takes no input: everything comes from the submission being retried. */
export const retrySchema = z.strictObject({});
