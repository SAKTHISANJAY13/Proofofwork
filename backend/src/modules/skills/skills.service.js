import { Skill } from '@proofwork/shared/models';
import { SKILL_CATEGORIES, SKILL_STATUS } from '@proofwork/shared/constants';
import { escapeRegExp, normalizeKey } from '@proofwork/shared/text';
import { toSkillView } from './skills.serializers.js';

const CANDIDATE_CAP = 200; // upper bound on rows ranked in memory per search

/**
 * Skill search and browse. Only ACTIVE skills are ever returned: inactive skills
 * can't be newly claimed (P4-3), so they aren't offered.
 */
export function createSkillsService() {
  return {
    /**
     * Ranking: name starts with the query → a word in the name starts with it →
     * an alias starts with it; ties alphabetical. The query is normalized
     * (case/whitespace/NFKC) and regex-escaped, so input can't inject a pattern.
     */
    async search({ q, category, kind, limit }) {
      const filter = { status: SKILL_STATUS.ACTIVE };
      if (category) filter.category = category;
      if (kind) filter.kind = kind;

      const key = normalizeKey(q);
      if (!key) {
        const rows = await Skill.find(filter).sort({ category: 1, nameKey: 1 }).limit(limit).lean();
        return rows.map(toSkillView);
      }

      const escaped = escapeRegExp(key);
      const startsWith = new RegExp(`^${escaped}`);
      const wordStartsWith = new RegExp(`(^|[\\s&/(-])${escaped}`);
      const rows = await Skill.find({
        ...filter,
        $or: [{ nameKey: wordStartsWith }, { aliasKeys: startsWith }],
      })
        .limit(CANDIDATE_CAP)
        .lean();

      const rank = (s) => {
        if (startsWith.test(s.nameKey)) return 0;
        if (wordStartsWith.test(s.nameKey)) return 1;
        return 2;
      };
      return rows
        .map((s) => ({ s, r: rank(s) }))
        .sort((a, b) => a.r - b.r || a.s.nameKey.localeCompare(b.s.nameKey))
        .slice(0, limit)
        .map(({ s }) => toSkillView(s));
    },

    /** Categories that currently have active skills, in the taxonomy's display order. */
    async categories() {
      const counts = await Skill.aggregate([
        { $match: { status: SKILL_STATUS.ACTIVE } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
      ]);
      const byName = new Map(counts.map((c) => [c._id, c.count]));
      return SKILL_CATEGORIES.filter((c) => byName.has(c)).map((category) => ({
        category,
        count: byName.get(category),
      }));
    },
  };
}
