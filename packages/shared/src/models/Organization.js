import mongoose from 'mongoose';
import { ORG_LIMITS, ORG_STATUS } from '../constants/index.js';
import { guardImmutablePaths } from './immutable.js';

/**
 * An employer organization (docs/database-design.md §2.7). New organizations wait in
 * PENDING until an admin reviews them (P3). Names need not be unique; the slug is.
 */
const organizationSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: ORG_LIMITS.NAME_MIN,
      maxlength: ORG_LIMITS.NAME_MAX,
    },
    // Stable identifier made from the first name; renaming never changes it.
    slug: { type: String, required: true, match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ },
    website: { type: String, default: null, maxlength: 200 },
    description: { type: String, default: null, maxlength: ORG_LIMITS.DESCRIPTION_MAX },
    status: {
      type: String,
      required: true,
      enum: Object.values(ORG_STATUS),
      default: ORG_STATUS.PENDING,
    },
    // Version of what an admin reviews: +1 on a name or website change and on
    // resubmission. Approve/reject must send the version they looked at (P5-11).
    revision: { type: Number, required: true, default: 1, min: 1 },
    // Concurrency guard: every transaction that changes members, invites or status
    // increments this FIRST, so such transactions on one organization can't overlap
    // unnoticed. Never returned by the API.
    membershipVersion: { type: Number, default: 0 },
    // Cleared (null) if that person deletes their account.
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    submittedAt: { type: Date, required: true },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    // Why it was rejected or suspended.
    reviewNote: { type: String, default: null, maxlength: ORG_LIMITS.REASON_MAX },
  },
  { timestamps: true },
);

organizationSchema.index({ slug: 1 }, { unique: true });
// Admin review queue: one status, oldest submission first, stable tie-break.
organizationSchema.index({ status: 1, submittedAt: 1, _id: 1 });
guardImmutablePaths(organizationSchema, ['slug']);

export const Organization =
  mongoose.models.Organization || mongoose.model('Organization', organizationSchema);
