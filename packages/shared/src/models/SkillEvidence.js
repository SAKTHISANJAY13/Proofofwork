import mongoose from 'mongoose';
import { DIFFICULTY, EVIDENCE_LEVEL, VERDICT } from '../constants/index.js';

const { ObjectId } = mongoose.Schema.Types;

const count = { type: Number, required: true, min: 0 };
const ref = (model) => ({ type: ObjectId, ref: model, required: true });

/** What one challenge shows about the skill: the submission that stands for it. */
const contributionSchema = new mongoose.Schema(
  {
    challengeId: ref('Challenge'),
    challengeVersionId: ref('ChallengeVersion'),
    versionNumber: { type: Number, required: true, min: 1 },
    difficulty: { type: String, required: true, enum: Object.values(DIFFICULTY) },
    passed: { type: Boolean, required: true },
    verdict: { type: String, required: true, enum: Object.values(VERDICT) },
    attempts: count,
    submissionId: ref('Submission'),
    evaluationId: ref('Evaluation'),
    submittedAt: { type: Date, required: true },
    completedAt: { type: Date, required: true },
    firstPassedAt: { type: Date, default: null },
  },
  { _id: false },
);

const difficultyCounts = new mongoose.Schema({ assessed: count, passed: count }, { _id: false });

/**
 * A student's evidence for one skill (docs/database-design.md §2.14): facts derived
 * from their evaluations, replaced as a whole by every recalculation. It holds no
 * status and no claim: both are applied when reading, so claiming and publishing
 * need no recalculation. No source code or test data.
 */
const skillEvidenceSchema = new mongoose.Schema(
  {
    studentId: ref('User'),
    skillId: ref('Skill'),
    rulesVersion: { type: String, required: true },
    uniqueAssessed: count,
    uniquePassed: count,
    passedMediumOrHard: count,
    byDifficulty: Object.fromEntries(
      Object.values(DIFFICULTY).map((d) => [d, { type: difficultyCounts, required: true }]),
    ),
    level: { type: Number, required: true, enum: Object.values(EVIDENCE_LEVEL) },
    lastAssessedAt: { type: Date, required: true },
    /** When the passes first met the count thresholds (not availability). */
    countsMetAt: { type: Date, default: null },
    contributions: { type: [contributionSchema], default: [] },
    computedAt: { type: Date, required: true },
  },
  { timestamps: false },
);

// One row per student and skill, whatever runs concurrently.
skillEvidenceSchema.index({ studentId: 1, skillId: 1 }, { unique: true });
// Discovery: one skill, most passes first.
skillEvidenceSchema.index({ skillId: 1, uniquePassed: -1, studentId: 1, level: 1 });

export const SkillEvidence =
  mongoose.models.SkillEvidence || mongoose.model('SkillEvidence', skillEvidenceSchema);
