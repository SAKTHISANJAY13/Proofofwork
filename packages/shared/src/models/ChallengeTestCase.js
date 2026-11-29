import mongoose from 'mongoose';
import { CHALLENGE_LIMITS, TEST_VISIBILITY } from '../constants/index.js';
import { guardNeverUpdated } from './immutable.js';

/**
 * Test data, in its own collection so that no challenge query can project it
 * (docs/database-design.md §2.12). A record is NEVER updated: editing a test inserts
 * a new one and repoints the draft, so published versions keep exactly what they had.
 * A record is deleted only when no version refers to it.
 */
const testData = {
  type: String,
  select: false, // a query must ask for the data by name
  // A custom message: Mongoose's own would repeat the value, possibly into a log.
  validate: {
    validator: (value) => value.length <= CHALLENGE_LIMITS.TEST_BYTES_MAX,
    message: 'Test data is too large.',
  },
};

const challengeTestCaseSchema = new mongoose.Schema(
  {
    challengeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Challenge', required: true },
    visibility: { type: String, required: true, enum: Object.values(TEST_VISIBILITY) },
    // Not `required`: an empty input or expected output is valid.
    input: { ...testData, default: '' },
    expectedOutput: { ...testData, default: '' },
    explanation: { type: String, default: null, maxlength: CHALLENGE_LIMITS.EXPLANATION_MAX },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

challengeTestCaseSchema.index({ challengeId: 1 });
guardNeverUpdated(challengeTestCaseSchema);

export const ChallengeTestCase =
  mongoose.models.ChallengeTestCase || mongoose.model('ChallengeTestCase', challengeTestCaseSchema);
