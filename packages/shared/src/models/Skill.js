import mongoose from 'mongoose';
import { SKILL_CATEGORIES, SKILL_KIND, SKILL_STATUS } from '../constants/index.js';
import { normalizeKey, slugify } from '../text/index.js';

/**
 * Platform-managed skill taxonomy (docs/database-design.md §2.5). Loaded from the
 * versioned seed file until the admin UI exists (Phase 13). Never hard-deleted:
 * claims and (later) evidence keep referencing it; retiring = status INACTIVE.
 */
const skillSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 60 },
    // Normalized name: the uniqueness key that blocks "C++" vs " c++ " duplicates.
    nameKey: { type: String, required: true },
    // Stable public identifier; never changes once created (claims/evidence/URLs rely on it).
    slug: { type: String, required: true, immutable: true, match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ },
    description: { type: String, trim: true, maxlength: 300, default: '' },
    category: { type: String, required: true, enum: SKILL_CATEGORIES },
    kind: { type: String, required: true, enum: Object.values(SKILL_KIND) },
    aliases: { type: [{ type: String, trim: true, maxlength: 60 }], default: [] },
    aliasKeys: { type: [String], default: [] },
    // Maps a submission language (e.g. "cpp17") to its LANGUAGE skill (E3).
    languageKey: { type: String, default: undefined },
    status: { type: String, enum: Object.values(SKILL_STATUS), default: SKILL_STATUS.ACTIVE },
    // Concurrency guard: claiming a skill, and publishing a challenge tagged with it,
    // bump this in the same transaction, so it write-conflicts with a concurrent
    // retirement (a write to this same document). Not a usage statistic (removals
    // don't lower it) and never returned by the API.
    claimVersion: { type: Number, default: 0 },
    // Set by whatever retires the skill. Evidence counts only work submitted before
    // `retiredAt`, against the availability the skill had then (Phase 9).
    retiredAt: { type: Date, default: null },
    availabilityAtRetirement: { type: Number, default: null, min: 0 },
  },
  { timestamps: true },
);

// Derived keys are always recomputed from the source fields on save.
skillSchema.pre('validate', function () {
  this.nameKey = normalizeKey(this.name);
  this.aliasKeys = [...new Set(this.aliases.map(normalizeKey).filter(Boolean))];
  if (!this.slug) this.slug = slugify(this.name);
});

skillSchema.index({ slug: 1 }, { unique: true });
skillSchema.index({ nameKey: 1 }, { unique: true });
skillSchema.index({ status: 1, category: 1, nameKey: 1 });
skillSchema.index({ aliasKeys: 1 });
skillSchema.index(
  { languageKey: 1 },
  { unique: true, partialFilterExpression: { languageKey: { $type: 'string' } } },
);

skillSchema.virtual('assessable').get(function () {
  return this.kind !== SKILL_KIND.CLAIM_ONLY;
});

export const Skill = mongoose.models.Skill || mongoose.model('Skill', skillSchema);
