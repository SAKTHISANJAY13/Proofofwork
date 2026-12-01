import mongoose from 'mongoose';
import {
  CHALLENGE_LIMITS,
  DIFFICULTY,
  LANGUAGES,
  TEST_VISIBILITY,
  VERSION_STATE,
} from '../constants/index.js';
import { guardDraftOnly, guardImmutablePaths } from './immutable.js';

const { ObjectId } = mongoose.Schema.Types;

/** One test of a version. Array order is test order. */
const testRefSchema = new mongoose.Schema(
  {
    testCaseId: { type: ObjectId, ref: 'ChallengeTestCase', required: true },
    visibility: { type: String, required: true, enum: Object.values(TEST_VISIBILITY) },
    inputHash: { type: String, required: true }, // rejects duplicate inputs
    inputBytes: { type: Number, required: true, min: 0 },
    outputBytes: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const section = (max) => ({ type: String, default: '', maxlength: max });

/**
 * The content of a challenge at one version (docs/database-design.md §2.11). Edited
 * while DRAFT; once PUBLISHED it never changes, so a submission can be judged and
 * explained against exactly what it was sent for.
 */
const challengeVersionSchema = new mongoose.Schema(
  {
    challengeId: { type: ObjectId, ref: 'Challenge', required: true },
    number: { type: Number, required: true, min: 1 },
    state: {
      type: String,
      required: true,
      enum: Object.values(VERSION_STATE),
      default: VERSION_STATE.DRAFT,
    },
    title: { type: String, required: true, maxlength: CHALLENGE_LIMITS.TITLE_MAX },
    statement: section(CHALLENGE_LIMITS.STATEMENT_MAX),
    inputFormat: section(CHALLENGE_LIMITS.SECTION_MAX),
    outputFormat: section(CHALLENGE_LIMITS.SECTION_MAX),
    constraints: section(CHALLENGE_LIMITS.SECTION_MAX),
    difficulty: { type: String, required: true, enum: Object.values(DIFFICULTY) },
    skillIds: [{ type: ObjectId, ref: 'Skill' }],
    limits: {
      timeLimitMs: {
        type: Number,
        required: true,
        default: CHALLENGE_LIMITS.TIME_MS_DEFAULT,
        min: CHALLENGE_LIMITS.TIME_MS_MIN,
        max: CHALLENGE_LIMITS.TIME_MS_MAX,
      },
      memoryLimitMb: {
        type: Number,
        required: true,
        default: CHALLENGE_LIMITS.MEMORY_MB_DEFAULT,
        min: CHALLENGE_LIMITS.MEMORY_MB_MIN,
        max: CHALLENGE_LIMITS.MEMORY_MB_MAX,
      },
    },
    languages: { type: [{ type: String, enum: LANGUAGES }], default: () => [...LANGUAGES] },
    tests: { type: [testRefSchema], default: [] },
    // Admin only; run only in the sandbox, to validate the version (P8-6).
    referenceSolution: {
      type: new mongoose.Schema(
        { language: { type: String, enum: LANGUAGES }, sourceCode: String },
        { _id: false },
      ),
      default: null,
      select: false,
    },
    changeNote: { type: String, default: null, maxlength: CHALLENGE_LIMITS.CHANGE_NOTE_MAX },
    publishedAt: { type: Date, default: null },
    // When the reference solution first passed these tests; the worker sets it (P8-6).
    validatedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

challengeVersionSchema.index({ challengeId: 1, number: 1 }, { unique: true });
// At most one draft per challenge.
challengeVersionSchema.index(
  { challengeId: 1 },
  { unique: true, partialFilterExpression: { state: VERSION_STATE.DRAFT } },
);
/**
 * The one change a published version allows (P8-6): recording, once, that its
 * reference solution passed. Exactly `updateOne` with `$set: {validatedAt}` on a
 * version that has none yet; nothing else may ride along.
 */
function recordsValidation(hook, query) {
  if (hook !== 'updateOne' || query.getOptions().upsert) return false;
  const filter = query.getFilter();
  const update = query.getUpdate() ?? {};
  return (
    filter.state === VERSION_STATE.PUBLISHED &&
    filter.validatedAt === null &&
    Object.keys(update).join() === '$set' &&
    Object.keys(update.$set ?? {}).join() === 'validatedAt' &&
    update.$set.validatedAt instanceof Date
  );
}

guardImmutablePaths(challengeVersionSchema, ['challengeId', 'number']);
guardDraftOnly(challengeVersionSchema, VERSION_STATE.DRAFT, { allow: recordsValidation });

export const ChallengeVersion =
  mongoose.models.ChallengeVersion || mongoose.model('ChallengeVersion', challengeVersionSchema);
