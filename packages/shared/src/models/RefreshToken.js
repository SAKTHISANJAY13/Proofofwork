import mongoose from 'mongoose';

/**
 * One document per issued refresh token. Raw tokens are never stored: only the
 * SHA-256 hash, plus a random salt used to derive the successor deterministically
 * (see docs/auth-design.md, refresh rotation).
 */
const refreshTokenSchema = new mongoose.Schema(
  {
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', required: true },
    tokenHash: { type: String, required: true },
    salt: { type: String, required: true },
    generation: { type: Number, required: true, min: 0 },
    // min(issuedAt + 7 days, session.absoluteExpiresAt)
    expiresAt: { type: Date, required: true },
    rotatedAt: { type: Date, default: null },
    replacedByHash: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

refreshTokenSchema.index({ tokenHash: 1 }, { unique: true });
refreshTokenSchema.index({ sessionId: 1 });
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshToken =
  mongoose.models.RefreshToken || mongoose.model('RefreshToken', refreshTokenSchema);
