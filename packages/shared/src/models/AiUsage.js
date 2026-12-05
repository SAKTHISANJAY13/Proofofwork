import mongoose from 'mongoose';

const count = { type: Number, default: 0, min: 0 };

/** Provider calls and tokens per UTC day: the platform's spending cap. No personal data. */
const aiUsageSchema = new mongoose.Schema(
  {
    _id: { type: String }, // YYYY-MM-DD
    calls: count,
    inputTokens: count,
    outputTokens: count,
  },
  { timestamps: false, versionKey: false },
);

export const AiUsage = mongoose.models.AiUsage || mongoose.model('AiUsage', aiUsageSchema);
