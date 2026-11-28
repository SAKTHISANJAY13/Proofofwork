import mongoose from 'mongoose';
import { INVITE_STATUS, ORG_LIMITS, ORG_ROLES } from '../constants/index.js';
import { guardImmutablePaths } from './immutable.js';

/**
 * An emailed invitation to join an organization. Only the SHA-256 of its token is
 * stored. Single use: it leaves PENDING exactly once.
 */
const organizationInviteSchema = new mongoose.Schema(
  {
    orgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    role: { type: String, required: true, enum: Object.values(ORG_ROLES) },
    tokenHash: { type: String, required: true },
    // Cleared (null) if that person deletes their account.
    invitedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    status: {
      type: String,
      required: true,
      enum: Object.values(INVITE_STATUS),
      default: INVITE_STATUS.PENDING,
    },
    expiresAt: { type: Date, required: true },
    acceptedAt: { type: Date, default: null },
    acceptedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

organizationInviteSchema.index({ tokenHash: 1 }, { unique: true });
// At most one PENDING invite per address in one organization.
organizationInviteSchema.index(
  { orgId: 1, email: 1 },
  { unique: true, partialFilterExpression: { status: INVITE_STATUS.PENDING } },
);
organizationInviteSchema.index({ orgId: 1, status: 1, createdAt: -1 });
organizationInviteSchema.index({ email: 1 });
organizationInviteSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: ORG_LIMITS.INVITE_RETENTION_SECONDS },
);
guardImmutablePaths(organizationInviteSchema, ['orgId', 'email', 'tokenHash', 'expiresAt']);

export const OrganizationInvite =
  mongoose.models.OrganizationInvite ||
  mongoose.model('OrganizationInvite', organizationInviteSchema);
