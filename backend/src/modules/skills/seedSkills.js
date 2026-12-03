import { z } from 'zod';
import { Skill } from '@proofwork/shared/models';
import { SKILL_CATEGORIES, SKILL_KIND, SKILL_STATUS } from '@proofwork/shared/constants';
import { markAllEvidenceDue } from '@proofwork/shared/evidence';
import { normalizeKey } from '@proofwork/shared/text';
import { loadAvailability } from '../challenges/evidenceAccess.js';

const entrySchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    name: z.string().trim().min(1).max(60),
    kind: z.enum(Object.values(SKILL_KIND)),
    category: z.enum(SKILL_CATEGORIES),
    description: z.string().trim().max(300).default(''),
    aliases: z.array(z.string().trim().min(1).max(60)).default([]),
    languageKey: z.string().optional(),
    status: z.enum(Object.values(SKILL_STATUS)).default(SKILL_STATUS.ACTIVE),
  })
  .strict();

/**
 * Validate the whole taxonomy before touching the database: every entry is well
 * formed, and no two skills share a slug, a normalized name, or a search key
 * (a name or alias of one skill can't be the name/alias of another).
 */
export function validateTaxonomy(entries) {
  const parsed = entries.map((e, i) => {
    const r = entrySchema.safeParse(e);
    if (!r.success)
      throw new Error(`Skill #${i} (${e?.slug ?? '?'}) is invalid: ${r.error.message}`);
    return r.data;
  });
  const owners = new Map();
  const claim = (key, slug, what) => {
    const owner = owners.get(key);
    if (owner && owner !== slug)
      throw new Error(`Duplicate ${what} "${key}" in ${owner} and ${slug}`);
    owners.set(key, slug);
  };
  const slugs = new Set();
  for (const s of parsed) {
    if (slugs.has(s.slug)) throw new Error(`Duplicate slug "${s.slug}"`);
    slugs.add(s.slug);
    claim(normalizeKey(s.name), s.slug, 'name');
    for (const alias of s.aliases) claim(normalizeKey(alias), s.slug, 'alias');
  }
  return parsed;
}

const FIELDS = ['name', 'kind', 'category', 'description', 'aliases', 'languageKey', 'status'];

/**
 * Retiring a skill freezes what evidence needs to know about it: when, and how many
 * challenges counted just before. Bringing it back clears both.
 */
async function recordRetirement(skill, now) {
  if (skill.status === SKILL_STATUS.INACTIVE) {
    skill.retiredAt = now;
    skill.availabilityAtRetirement = (await loadAvailability()).get(String(skill._id)) ?? 0;
  } else {
    skill.retiredAt = null;
    skill.availabilityAtRetirement = null;
  }
}

/**
 * Upsert the taxonomy by slug. Idempotent; NEVER deletes (claims and evidence keep
 * pointing at skills). Skills in the database but missing from the file are reported,
 * not removed.
 * @returns {{ created: string[], updated: string[], unchanged: string[], notInFile: string[] }}
 */
export async function seedSkills(entries, { now = new Date() } = {}) {
  const skills = validateTaxonomy(entries);
  const result = { created: [], updated: [], unchanged: [], notInFile: [] };

  let statusChanged = false;
  for (const entry of skills) {
    const existing = await Skill.findOne({ slug: entry.slug });
    if (!existing) {
      await Skill.create(entry);
      result.created.push(entry.slug);
      continue;
    }
    for (const field of FIELDS) existing.set(field, entry[field]);
    if (existing.isModified('status')) {
      await recordRetirement(existing, now);
      statusChanged = true;
    }
    if (existing.isModified()) {
      await existing.save();
      result.updated.push(entry.slug);
    } else {
      result.unchanged.push(entry.slug);
    }
  }

  // After the writes: what may be counted for a retired or revived skill has changed.
  if (statusChanged) await markAllEvidenceDue({ now });

  const inFile = new Set(skills.map((s) => s.slug));
  result.notInFile = (await Skill.find({}, { slug: 1 }).lean())
    .map((s) => s.slug)
    .filter((slug) => !inFile.has(slug));
  return result;
}
