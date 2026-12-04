import { z } from 'zod';
import { SHORTLIST_LIMITS } from '@proofwork/shared/constants';
import { objectIdString, optionalText } from '../../lib/schemas.js';

const orgId = objectIdString('Invalid organization id.');
const studentId = objectIdString('Invalid candidate id.');
const noteId = objectIdString('Invalid note id.');

export const orgParams = z.strictObject({ orgId });
export const entryParams = z.strictObject({ orgId, studentId });
export const noteParams = z.strictObject({ orgId, studentId, noteId });

/** Cleaned and trimmed; nothing left means nothing to store. */
const body = optionalText(SHORTLIST_LIMITS.NOTE_MAX, { multiline: true }).refine(
  (v) => v !== null,
  'Write something first.',
);
export const createNoteSchema = z.strictObject({ body });
export const updateNoteSchema = z.strictObject({ body, revision: z.number().int().min(1) });
