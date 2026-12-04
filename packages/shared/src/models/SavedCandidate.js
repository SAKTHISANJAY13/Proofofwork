import mongoose from 'mongoose';
import { guardImmutablePaths } from './immutable.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * One candidate on an organization's shortlist (docs/database-design.md §2.17). It
 * copies nothing about the student: what may be shown is looked up on every read.
 */
const savedCandidateSchema = new mongoose.Schema(
  {
    orgId: { type: ObjectId, ref: 'Organization', required: true },
    studentId: { type: ObjectId, ref: 'User', required: true },
    /** Cleared when that member deletes their account. */
    savedBy: { type: ObjectId, ref: 'User', default: null },
    createdAt: { type: Date, required: true },
  },
  { timestamps: false },
);

// One entry per organization and candidate, whatever runs concurrently.
savedCandidateSchema.index({ orgId: 1, studentId: 1 }, { unique: true });
savedCandidateSchema.index({ orgId: 1, createdAt: -1, _id: -1 });
savedCandidateSchema.index({ studentId: 1 }); // account deletion
guardImmutablePaths(savedCandidateSchema, ['orgId', 'studentId']);

export const SavedCandidate =
  mongoose.models.SavedCandidate || mongoose.model('SavedCandidate', savedCandidateSchema);
