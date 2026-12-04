import {
  Challenge,
  Organization,
  Skill,
  SkillEvidence,
  StudentSkill,
  User,
} from '@proofwork/shared/models';
import { CHALLENGE_STATUS, ORG_STATUS, ROLES, USER_STATUS } from '@proofwork/shared/constants';
import { toSkillView } from '../skills/skills.serializers.js';
import { toAdminSkillView } from './admin.serializers.js';

/** One exact, indexed count per value: `{ value: count }`. */
async function countEach(values, count) {
  const counts = await Promise.all(values.map(count));
  return Object.fromEntries(values.map((value, i) => [value, counts[i]]));
}

const bySkill = (rows) => new Map(rows.map((row) => [String(row._id), row.count]));
const groupBy = (field) => ({ $group: { _id: field, count: { $sum: 1 } } });

/** Counts for the admin dashboard, and the read-only view of the skill taxonomy. */
export function createAdminOverview() {
  return {
    async stats() {
      const [users, organizations, challenges] = await Promise.all([
        countEach(Object.values(ROLES), (role) =>
          countEach(Object.values(USER_STATUS), (status) => User.countDocuments({ role, status })),
        ),
        countEach(Object.values(ORG_STATUS), (status) => Organization.countDocuments({ status })),
        countEach(Object.values(CHALLENGE_STATUS), (status) =>
          Challenge.countDocuments({ status }),
        ),
      ]);
      return { users, organizations, challenges };
    },

    /** Every skill, retired ones included, with what refers to it. */
    async skills() {
      const [skills, claims, challenges, evidence] = await Promise.all([
        Skill.find().sort({ category: 1, nameKey: 1 }).lean(),
        StudentSkill.aggregate([groupBy('$skillId')]),
        Challenge.aggregate([
          { $match: { status: CHALLENGE_STATUS.PUBLISHED } },
          { $unwind: '$listing.skillIds' },
          groupBy('$listing.skillIds'),
        ]),
        SkillEvidence.aggregate([groupBy('$skillId')]),
      ]);
      const [claimCounts, challengeCounts, evidenceCounts] = [claims, challenges, evidence].map(
        bySkill,
      );
      return skills.map((skill) => {
        const id = String(skill._id);
        return toAdminSkillView(skill, toSkillView(skill), {
          claims: claimCounts.get(id) ?? 0,
          publishedChallenges: challengeCounts.get(id) ?? 0,
          evidenceRows: evidenceCounts.get(id) ?? 0,
        });
      });
    },
  };
}
