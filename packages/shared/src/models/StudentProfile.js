import mongoose from 'mongoose';
import { normalizeKey } from '../text/index.js';

/**
 * One per student, created on first save (docs/database-design.md §2.4).
 * The student's name lives on users.fullName (single source of truth).
 */
const educationSchema = new mongoose.Schema(
  {
    institution: { type: String, trim: true, maxlength: 150, default: null },
    degree: { type: String, trim: true, maxlength: 100, default: null },
    fieldOfStudy: { type: String, trim: true, maxlength: 100, default: null }, // "department"
    graduationYear: { type: Number, min: 1990, max: 2100, default: null },
  },
  { _id: false },
);

const studentProfileSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    headline: { type: String, trim: true, maxlength: 120, default: null },
    bio: { type: String, trim: true, maxlength: 2000, default: null },
    education: { type: educationSchema, default: null },
    // Normalized copies used by candidate filters later (R6); derived on save.
    educationKeys: {
      institution: { type: String, default: null },
      degree: { type: String, default: null },
    },
    links: {
      github: { type: String, maxlength: 200, default: null },
      linkedin: { type: String, maxlength: 200, default: null },
      portfolio: { type: String, maxlength: 200, default: null },
    },
    // Optional, city/country level only (P4-6).
    location: { type: String, trim: true, maxlength: 100, default: null },
    visibility: {
      discoverable: { type: Boolean, default: false }, // P1: opt-in
    },
    // Number of claimed skills. Maintained ONLY inside the claim/unclaim transactions,
    // together with the claim insert/delete, so the 30-claim limit holds under
    // concurrency (a conditional $inc is the guard). Never written from user input.
    claimedSkillsCount: { type: Number, default: 0, min: 0 },
    // Public share link (P4-8): only the SHA-256 hash of the token is stored.
    // null = no active link. Revoking deletes it; regenerating replaces it.
    publicLink: {
      type: new mongoose.Schema(
        { tokenHash: { type: String, required: true }, createdAt: { type: Date, required: true } },
        { _id: false },
      ),
      default: null,
    },
  },
  { timestamps: true },
);

studentProfileSchema.pre('validate', function () {
  this.educationKeys = {
    institution: this.education?.institution ? normalizeKey(this.education.institution) : null,
    degree: this.education?.degree ? normalizeKey(this.education.degree) : null,
  };
});

studentProfileSchema.index({ userId: 1 }, { unique: true });
studentProfileSchema.index(
  { 'publicLink.tokenHash': 1 },
  { unique: true, partialFilterExpression: { 'publicLink.tokenHash': { $type: 'string' } } },
);

export const StudentProfile =
  mongoose.models.StudentProfile || mongoose.model('StudentProfile', studentProfileSchema);
