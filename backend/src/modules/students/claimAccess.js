import { StudentSkill } from '@proofwork/shared/models';

/** What other modules may read of a student's claims: which skills, and since when. */

/** @returns {Promise<Map<string, Date>>} claim time by skill id */
export async function claimsOf(studentId) {
  const claims = await StudentSkill.find({ studentId }, { skillId: 1, createdAt: 1 }).lean();
  return new Map(claims.map((c) => [String(c.skillId), c.createdAt]));
}
