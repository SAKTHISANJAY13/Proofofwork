import mongoose from 'mongoose';
import { ROLES, USER_STATUS } from '../constants/index.js';

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    // Argon2id encoded hash. Never selected unless a query asks for it explicitly.
    passwordHash: { type: String, required: true, select: false },
    // Display name. Both roles need one, and employers have no separate profile record.
    fullName: { type: String, required: true, trim: true, minlength: 2, maxlength: 100 },
    role: { type: String, required: true, enum: Object.values(ROLES), immutable: true },
    status: { type: String, enum: Object.values(USER_STATUS), default: USER_STATUS.ACTIVE },
    emailVerifiedAt: { type: Date, default: null },
    passwordChangedAt: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    // Concurrency guard: every transaction that writes a student's data also bumps
    // this, so it write-conflicts with a concurrent account deletion (which deletes
    // this document). Whichever commits second retries and sees the other's result.
    dataVersion: { type: Number, default: 0 },
  },
  { timestamps: true },
);

userSchema.index({ email: 1 }, { unique: true });
// The admin user list (newest first), and its role and status filters and counts.
userSchema.index({ createdAt: -1, _id: -1 });
userSchema.index({ role: 1, status: 1, createdAt: -1 });

export const User = mongoose.models.User || mongoose.model('User', userSchema);
