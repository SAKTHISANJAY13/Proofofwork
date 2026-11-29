import mongoose from 'mongoose';
import { CHALLENGE_LIMITS, CHALLENGE_STATUS, DIFFICULTY } from '../constants/index.js';

/**
 * A challenge's identity and lifecycle (docs/database-design.md §2.10). The content
 * lives in `challengeVersions`. Holds no user ids: who did what is in the audit log.
 */
const listingSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, maxlength: CHALLENGE_LIMITS.TITLE_MAX },
    titleKey: { type: String, required: true },
    difficulty: { type: String, required: true, enum: Object.values(DIFFICULTY) },
    skillIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Skill' }],
  },
  { _id: false },
);

const challengeSchema = new mongoose.Schema(
  {
    // Fixed once published (P6-7).
    slug: {
      type: String,
      required: true,
      maxlength: CHALLENGE_LIMITS.SLUG_MAX,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    },
    status: {
      type: String,
      required: true,
      enum: Object.values(CHALLENGE_STATUS),
      default: CHALLENGE_STATUS.DRAFT,
    },
    // Concurrency guard: every admin write sends the revision it saw, and its
    // transaction bumps it first.
    revision: { type: Number, required: true, default: 1, min: 1 },
    currentVersionId: { type: mongoose.Schema.Types.ObjectId, default: null },
    draftVersionId: { type: mongoose.Schema.Types.ObjectId, default: null },
    // The highest version number that exists: the draft's while there is one.
    latestVersionNumber: { type: Number, required: true, default: 1, min: 1 },
    // What lists show and filter on. Mirrors the PUBLISHED version; the draft only
    // while never published, so unpublished changes can't show up in a list.
    listing: { type: listingSchema, required: true },
    publishedAt: { type: Date, default: null }, // first publication
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

challengeSchema.index({ slug: 1 }, { unique: true });
// Student explorer: newest published first, optionally by difficulty or skill.
challengeSchema.index({ status: 1, publishedAt: -1, _id: -1 });
challengeSchema.index({ status: 1, 'listing.difficulty': 1, publishedAt: -1, _id: -1 });
challengeSchema.index({ status: 1, 'listing.skillIds': 1, publishedAt: -1, _id: -1 });
// Admin list: every status, newest first.
challengeSchema.index({ createdAt: -1, _id: -1 });

export const Challenge = mongoose.models.Challenge || mongoose.model('Challenge', challengeSchema);
