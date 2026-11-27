import { StudentProfile, StudentSkill } from '@proofwork/shared/models';

/**
 * Recompute every profile's claimedSkillsCount from the actual claim records.
 * Normally they never drift (they change in the same transaction); this is the
 * one-off migration for profiles created before the counter existed, and a
 * safety net for operators.   npm run db:reconcile-claims
 *
 * @returns {Promise<{ checked: number, fixed: number }>}
 */
export async function reconcileClaimCounts() {
  const counts = await StudentSkill.aggregate([{ $group: { _id: '$studentId', n: { $sum: 1 } } }]);
  const actual = new Map(counts.map((c) => [String(c._id), c.n]));

  let checked = 0;
  let fixed = 0;
  for await (const p of StudentProfile.find({}, { userId: 1, claimedSkillsCount: 1 })
    .lean()
    .cursor()) {
    checked += 1;
    const n = actual.get(String(p.userId)) ?? 0;
    if (p.claimedSkillsCount !== n) {
      await StudentProfile.updateOne({ _id: p._id }, { $set: { claimedSkillsCount: n } });
      fixed += 1;
    }
    actual.delete(String(p.userId));
  }
  // Claims whose student has no profile at all (created before profiles were required).
  for (const [userId, n] of actual) {
    await StudentProfile.updateOne(
      { userId },
      { $setOnInsert: { userId }, $set: { claimedSkillsCount: n } },
      { upsert: true },
    );
    checked += 1;
    fixed += 1;
  }
  return { checked, fixed };
}
