import mongoose from 'mongoose';
import { SESSION_REVOKE_REASONS } from '../constants/index.js';
import { guardImmutablePaths } from './immutable.js';

/**
 * One document per login (a refresh-token "family"). Its _id is the `sid` claim in
 * access tokens. Checked on every authenticated request, so revocation is immediate.
 */
const sessionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // createdAt + 30 days. Refreshing never extends it (Q2).
    absoluteExpiresAt: { type: Date, required: true, immutable: true },
    revokedAt: { type: Date, default: null },
    revokeReason: {
      type: String,
      enum: [...Object.values(SESSION_REVOKE_REASONS), null],
      default: null,
    },
    lastRefreshedAt: { type: Date, default: null },
    userAgent: { type: String, maxlength: 256 },
    ip: { type: String, maxlength: 64 },
  },
  { timestamps: true },
);

sessionSchema.index({ userId: 1, revokedAt: 1 });
sessionSchema.index({ absoluteExpiresAt: 1 }, { expireAfterSeconds: 0 });
guardImmutablePaths(sessionSchema, ['absoluteExpiresAt', 'userId']);

export const Session = mongoose.models.Session || mongoose.model('Session', sessionSchema);
