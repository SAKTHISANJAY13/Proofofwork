import mongoose from 'mongoose';

/** Names and codes only: a message could quote what was being processed. */
const errorSchema = new mongoose.Schema(
  {
    name: { type: String, maxlength: 100 },
    code: { type: String, default: null, maxlength: 100 },
    at: { type: Date, required: true },
  },
  { _id: false },
);

/**
 * One per student with a graded submission (docs/database-design.md §2.15). It is
 * the durable "recalculate me" mark, the point every writer of a student's evidence
 * serializes on, and what operators look at. Written only through
 * `@proofwork/shared/evidence`.
 */
const evidenceStateSchema = new mongoose.Schema(
  {
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    /** Rises with every mark. `appliedRevision` is the one last calculated. */
    revision: { type: Number, default: 0, min: 0 },
    appliedRevision: { type: Number, default: 0, min: 0 },
    /** When to recalculate; null means up to date. */
    dueAt: { type: Date, default: null },
    /** Sticky: only an audited recalculation request moves a student to new rules. */
    rulesVersion: { type: String, required: true },
    calculatedAt: { type: Date, default: null },
    failures: { type: Number, default: 0, min: 0 },
    lastError: { type: errorSchema, default: null },
  },
  { timestamps: false },
);

evidenceStateSchema.index({ studentId: 1 }, { unique: true });
evidenceStateSchema.index({ dueAt: 1 }, { partialFilterExpression: { dueAt: { $type: 'date' } } });

export const EvidenceState =
  mongoose.models.EvidenceState || mongoose.model('EvidenceState', evidenceStateSchema);
