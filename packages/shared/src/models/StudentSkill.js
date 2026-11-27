import mongoose from 'mongoose';

/**
 * A claimed (self-declared) skill. NOT evidence: claims never carry a status; the
 * evidence status is computed by the server (always CLAIMED until Phase 9).
 * The unique index makes duplicate claims impossible, even under concurrent requests.
 */
const studentSkillSchema = new mongoose.Schema(
  {
    studentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    skillId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Skill',
      required: true,
      immutable: true,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

studentSkillSchema.index({ studentId: 1, skillId: 1 }, { unique: true });
studentSkillSchema.index({ studentId: 1, createdAt: -1 });
studentSkillSchema.index({ skillId: 1 });

export const StudentSkill =
  mongoose.models.StudentSkill || mongoose.model('StudentSkill', studentSkillSchema);
