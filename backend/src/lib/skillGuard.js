import { Skill } from '@proofwork/shared/models';
import { SKILL_STATUS } from '@proofwork/shared/constants';

/**
 * Concurrency guard against skill retirement, for a transaction that attaches
 * something new to a skill (a claim, a published challenge tag). Reading the skill
 * isn't enough: a transaction reads a snapshot, so a retirement committing meanwhile
 * would go unnoticed. Writing to the skill document forces an order:
 *   - retirement commits first → this write conflicts, the transaction is retried,
 *     and the retry no longer matches an ACTIVE skill;
 *   - this write happens first → the retirement waits until the transaction commits.
 * Returns false (and writes nothing) if the skill isn't ACTIVE.
 */
export async function lockActiveSkill(skillId, session) {
  const { matchedCount } = await Skill.updateOne(
    { _id: skillId, status: SKILL_STATUS.ACTIVE },
    { $inc: { claimVersion: 1 } },
    { session, timestamps: false }, // using a skill doesn't edit it
  );
  return matchedCount === 1;
}
