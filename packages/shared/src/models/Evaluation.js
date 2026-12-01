import mongoose from 'mongoose';
import {
  EVALUATION_LIMITS,
  EVALUATION_REASON,
  TEST_VISIBILITY,
  VERDICT,
} from '../constants/index.js';
import { guardNeverUpdated } from './immutable.js';

const { ObjectId } = mongoose.Schema.Types;

const measure = { type: Number, default: null, min: 0 };
const verdicts = Object.values(VERDICT);

/**
 * Program or compiler text, bounded in bytes. A custom message: Mongoose's own would
 * repeat the value, possibly into a log.
 */
const boundedText = (maxBytes) => ({
  type: String,
  default: null,
  validate: {
    validator: (v) => v === null || Buffer.byteLength(v, 'utf8') <= maxBytes,
    message: 'Text is too long.',
  },
});

/** One test of the version, in test order. Never its input or expected output. */
const testResultSchema = new mongoose.Schema(
  {
    testCaseId: { type: ObjectId, ref: 'ChallengeTestCase', required: true },
    visibility: { type: String, required: true, enum: Object.values(TEST_VISIBILITY) },
    // Null when the test wasn't run because the code didn't compile.
    verdict: { type: String, default: null, enum: [...verdicts, null] },
    cpuTimeMs: measure,
    wallTimeMs: measure,
    memoryKb: measure,
    // Why a WRONG_ANSWER wasn't a comparison.
    note: { type: String, default: null, enum: ['OUTPUT_LIMIT', null] },
    // What the program printed: PUBLIC tests only.
    outputPreview: boundedText(EVALUATION_LIMITS.OUTPUT_PREVIEW_BYTES_MAX),
    outputTruncated: { type: Boolean, default: false },
  },
  { _id: false },
);

testResultSchema.pre('validate', function () {
  if (this.visibility !== TEST_VISIBILITY.PUBLIC && this.outputPreview !== null) {
    this.invalidate('outputPreview', 'Only public tests keep output.');
  }
});

const engineSchema = new mongoose.Schema(
  {
    evaluatorVersion: { type: Number, required: true },
    comparison: { type: String, required: true },
    compiler: { type: String, required: true },
    imageId: { type: String, required: true },
    runtime: { type: String, required: true },
    workerId: { type: String, required: true },
  },
  { _id: false },
);

/**
 * The result of judging one submission (docs/database-design.md §2.13). Written once,
 * together with the submission's COMPLETED state (`settleSubmission`), and never
 * changed: evidence is recalculated from these (hard rules 3 and 4). It holds no
 * source code, test data or reference solution.
 */
const evaluationSchema = new mongoose.Schema(
  {
    submissionId: { type: ObjectId, ref: 'Submission', required: true },
    studentId: { type: ObjectId, ref: 'User', required: true },
    challengeId: { type: ObjectId, ref: 'Challenge', required: true },
    challengeVersionId: { type: ObjectId, ref: 'ChallengeVersion', required: true },
    versionNumber: { type: Number, required: true, min: 1 },
    // The submission's claim that produced it.
    claim: { type: Number, required: true, min: 1 },
    reason: { type: String, required: true, enum: Object.values(EVALUATION_REASON) },
    verdict: { type: String, required: true, enum: verdicts },
    testsPassed: { type: Number, required: true, min: 0 },
    testsTotal: { type: Number, required: true, min: 0 },
    score: { type: Number, required: true, min: 0, max: 100 }, // informational (E4)
    maxCpuTimeMs: measure,
    maxWallTimeMs: measure,
    maxMemoryKb: measure,
    compileOutput: boundedText(EVALUATION_LIMITS.COMPILE_OUTPUT_BYTES_MAX),
    // How the first crashing test ended.
    runtimeError: {
      type: new mongoose.Schema(
        { signal: { type: String, default: null }, exitCode: { type: Number, default: null } },
        { _id: false },
      ),
      default: null,
    },
    firstFailure: {
      type: new mongoose.Schema(
        {
          visibility: { type: String, required: true, enum: Object.values(TEST_VISIBILITY) },
          verdict: { type: String, required: true, enum: verdicts },
        },
        { _id: false },
      ),
      default: null,
    },
    tests: { type: [testResultSchema], default: [] },
    engine: { type: engineSchema, required: true },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, required: true },
  },
  { timestamps: false },
);

// One result per claim; evidence reads a student's results per challenge (Phase 9).
evaluationSchema.index({ submissionId: 1, claim: 1 }, { unique: true });
evaluationSchema.index({ studentId: 1, challengeId: 1 });

// Append-only. Deleting stays possible for account deletion (R5).
guardNeverUpdated(evaluationSchema);

export const Evaluation =
  mongoose.models.Evaluation || mongoose.model('Evaluation', evaluationSchema);
