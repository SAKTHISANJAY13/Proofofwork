import { SKILL_KIND, SKILL_STATUS } from '@proofwork/shared/constants';

/** The only shape in which a skill leaves the API (allow-list). */
export function toSkillView(skill) {
  return {
    id: String(skill._id),
    name: skill.name,
    slug: skill.slug,
    description: skill.description ?? '',
    category: skill.category,
    kind: skill.kind,
    assessable: skill.kind !== SKILL_KIND.CLAIM_ONLY,
    active: skill.status === SKILL_STATUS.ACTIVE,
  };
}
