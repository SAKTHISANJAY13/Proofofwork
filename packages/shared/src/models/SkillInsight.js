import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

const analysisSchema = new mongoose.Schema(
  {
    summary: { type: String, required: true, maxlength: 600 },
    skillNotes: [{ _id: false, slug: String, note: { type: String, maxlength: 300 } }],
    // Pinned to the version it was said about; checked against what is open on read.
    recommendations: [
      {
        _id: false,
        challengeId: ObjectId,
        versionNumber: Number,
        reason: { type: String, maxlength: 300 },
      },
    ],
  },
  { _id: false },
);

/**
 * A student's consent to AI guidance and their latest analysis, one per student
 * (docs/database-design.md §2.20). Advisory text only: nothing reads it to decide a
 * status, result or ranking. What was sent to the provider is not stored.
 */
const skillInsightSchema = new mongoose.Schema(
  {
    studentId: { type: ObjectId, ref: 'User', required: true },
    consentVersion: { type: String, required: true },
    consentedAt: { type: Date, required: true },
    analysis: { type: analysisSchema, default: undefined },
    fingerprint: { type: String, default: null },
    provider: { type: String, default: null },
    model: { type: String, default: null },
    promptVersion: { type: String, default: null },
    generatedAt: { type: Date, default: null },
    // One generation at a time per student.
    leaseToken: { type: String, default: null },
    leaseUntil: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: false },
);

skillInsightSchema.index({ studentId: 1 }, { unique: true });
skillInsightSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const SkillInsight =
  mongoose.models.SkillInsight || mongoose.model('SkillInsight', skillInsightSchema);
