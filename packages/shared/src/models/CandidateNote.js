import mongoose from 'mongoose';
import { SHORTLIST_LIMITS } from '../constants/index.js';
import { guardImmutablePaths } from './immutable.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * An organization's private note about a candidate (docs/database-design.md §2.18).
 * Free text about a person: it goes to members of that organization and nowhere else,
 * including logs.
 */
const candidateNoteSchema = new mongoose.Schema(
  {
    orgId: { type: ObjectId, ref: 'Organization', required: true },
    studentId: { type: ObjectId, ref: 'User', required: true },
    /** Cleared when the author deletes their account. */
    authorId: { type: ObjectId, ref: 'User', default: null },
    body: { type: String, required: true, maxlength: SHORTLIST_LIMITS.NOTE_MAX },
    /** An edit names the revision it read, so it can't silently replace another. */
    revision: { type: Number, required: true, default: 1 },
    createdAt: { type: Date, required: true },
    editedAt: { type: Date, default: null },
  },
  { timestamps: false },
);

candidateNoteSchema.index({ orgId: 1, studentId: 1, createdAt: -1 });
candidateNoteSchema.index({ studentId: 1 }); // account deletion
guardImmutablePaths(candidateNoteSchema, ['orgId', 'studentId']);

export const CandidateNote =
  mongoose.models.CandidateNote || mongoose.model('CandidateNote', candidateNoteSchema);
