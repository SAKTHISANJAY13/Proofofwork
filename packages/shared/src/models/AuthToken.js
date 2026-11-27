import mongoose from 'mongoose';
import { AUTH_TOKEN_PURPOSE } from '../constants/index.js';

/** Single-use email tokens (verify email, reset password), stored as hashes. */
const authTokenSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    purpose: { type: String, required: true, enum: Object.values(AUTH_TOKEN_PURPOSE) },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

authTokenSchema.index({ tokenHash: 1 }, { unique: true });
authTokenSchema.index({ userId: 1, purpose: 1 });
authTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AuthToken = mongoose.models.AuthToken || mongoose.model('AuthToken', authTokenSchema);
