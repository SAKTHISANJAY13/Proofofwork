import mongoose from 'mongoose';
import { EVIDENCE_REBUILD_STATUS } from '../constants/index.js';

const count = { type: Number, default: 0, min: 0 };

/**
 * A "recalculate everyone" request and how far the worker has got with it
 * (docs/database-design.md §2.18). It marks students as due, as a single request
 * does; it calculates nothing and holds no status of anyone's.
 */
const evidenceRebuildSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      required: true,
      enum: Object.values(EVIDENCE_REBUILD_STATUS),
      default: EVIDENCE_REBUILD_STATUS.PENDING,
    },
    // Present only while unfinished: the unique index allows one such document.
    open: { type: Boolean },
    // The last student handled (ids are walked in order); null before the first and
    // once finished, so a finished rebuild names no one.
    cursor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    total: count,
    marked: count,
    failed: count,
    requestedAt: { type: Date, required: true },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: false },
);

evidenceRebuildSchema.index({ open: 1 }, { unique: true, partialFilterExpression: { open: true } });
evidenceRebuildSchema.index({ requestedAt: -1 });

export const EvidenceRebuild =
  mongoose.models.EvidenceRebuild || mongoose.model('EvidenceRebuild', evidenceRebuildSchema);
