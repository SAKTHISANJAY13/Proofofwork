import mongoose from 'mongoose';
import { ORG_ROLES } from '../constants/index.js';
import { guardImmutablePaths } from './immutable.js';

/**
 * Membership of an EMPLOYER in an organization. `createdAt` is when they joined.
 * The service keeps at least one OWNER per organization.
 */
const organizationMemberSchema = new mongoose.Schema(
  {
    orgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    role: { type: String, required: true, enum: Object.values(ORG_ROLES) },
  },
  { timestamps: true },
);

// D1: one organization per employer account, enforced by the database.
organizationMemberSchema.index({ userId: 1 }, { unique: true });
organizationMemberSchema.index({ orgId: 1, userId: 1 }, { unique: true });
organizationMemberSchema.index({ orgId: 1, role: 1 });
guardImmutablePaths(organizationMemberSchema, ['orgId', 'userId']);

export const OrganizationMember =
  mongoose.models.OrganizationMember ||
  mongoose.model('OrganizationMember', organizationMemberSchema);
