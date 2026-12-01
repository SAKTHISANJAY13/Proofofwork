import mongoose from 'mongoose';
import {
  EVALUATION_LIMITS,
  TEST_VISIBILITY,
  VALIDATION_FAILURES,
  VALIDATION_STATUS,
  VERDICT,
} from '../constants/index.js';
import { guardNeverUpdated } from './immutable.js';

const { ObjectId } = mongoose.Schema.Types;

const measure = { type: Number, default: null, min: 0 };

/**
 * One check of a published version's reference solution against its tests, with the
 * compiler that judges students (docs/database-design.md §2.13a, P8-6). Written once.
 * It holds no test data and no user id, and of the solution only what the compiler
 * quoted if it didn't compile.
 */
const challengeValidationSchema = new mongoose.Schema(
  {
    challengeId: { type: ObjectId, ref: 'Challenge', required: true },
    challengeVersionId: { type: ObjectId, ref: 'ChallengeVersion', required: true },
    versionNumber: { type: Number, required: true, min: 1 },
    status: { type: String, required: true, enum: Object.values(VALIDATION_STATUS) },
    reason: { type: String, default: null, enum: [...VALIDATION_FAILURES, null] },
    tests: {
      type: [
        new mongoose.Schema(
          {
            visibility: { type: String, required: true, enum: Object.values(TEST_VISIBILITY) },
            verdict: { type: String, required: true, enum: Object.values(VERDICT) },
            cpuTimeMs: measure,
            wallTimeMs: measure,
            memoryKb: measure,
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    maxCpuTimeMs: measure,
    maxMemoryKb: measure,
    // The compiler's messages about a reference solution that didn't compile. They
    // can quote the solution: administrators only.
    compileOutput: {
      type: String,
      default: null,
      validate: {
        validator: (v) =>
          v === null || Buffer.byteLength(v, 'utf8') <= EVALUATION_LIMITS.COMPILE_OUTPUT_BYTES_MAX,
        message: 'Text is too long.',
      },
    },
    // A solution using more than half the time limit leaves students little room.
    slow: { type: Boolean, default: false },
    imageId: { type: String, required: true },
    runtime: { type: String, required: true },
    compiler: { type: String, required: true },
    finishedAt: { type: Date, required: true },
  },
  { timestamps: false },
);

// The newest result of a version; whether this image has already judged it.
challengeValidationSchema.index({ challengeVersionId: 1, finishedAt: -1 });

guardNeverUpdated(challengeValidationSchema);

export const ChallengeValidation =
  mongoose.models.ChallengeValidation ||
  mongoose.model('ChallengeValidation', challengeValidationSchema);
