import { Skill } from '@proofwork/shared/models';
import { escapeRegExp, normalizeKey } from '@proofwork/shared/text';

/**
 * The Mongo filter for the difficulty, skill and title filters of a challenge list
 * (P6-12). Several skills means a challenge must have all of them. The title search
 * is normalized and escaped, so input can't inject a pattern.
 *
 * @returns {Promise<object | null>} null when nothing can match (an unknown skill)
 */
export async function listingFilter({ q, difficulty, skill }) {
  const filter = {};
  if (difficulty) filter['listing.difficulty'] = difficulty;
  const slugs = [...new Set(skill ?? [])];
  if (slugs.length) {
    const ids = await Skill.find({ slug: { $in: slugs } }).distinct('_id');
    if (ids.length !== slugs.length) return null;
    filter['listing.skillIds'] = { $all: ids };
  }
  const key = normalizeKey(q);
  if (key) filter['listing.titleKey'] = new RegExp(escapeRegExp(key));
  return filter;
}

/** Skills by id, for turning a page of challenges into names. */
export async function skillsById(skillIds) {
  const skills = await Skill.find({ _id: { $in: skillIds } }).lean();
  return new Map(skills.map((s) => [String(s._id), s]));
}
