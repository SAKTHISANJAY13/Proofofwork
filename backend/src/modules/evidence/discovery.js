/**
 * Finding students by their stored evidence. A level in a row corresponds to a
 * minimum status; availability, which DEMONSTRATED also needs, is the same for
 * everyone and is checked by the caller before searching.
 */
import mongoose from 'mongoose';
import { SkillEvidence } from '@proofwork/shared/models';
import { EVIDENCE_LEVEL, EVIDENCE_STATUS } from '@proofwork/shared/constants';

const LEVEL_FOR = Object.freeze({
  [EVIDENCE_STATUS.ASSESSED]: EVIDENCE_LEVEL.ASSESSED,
  [EVIDENCE_STATUS.PARTIALLY_DEMONSTRATED]: EVIDENCE_LEVEL.PASSED,
  [EVIDENCE_STATUS.DEMONSTRATED]: EVIDENCE_LEVEL.COUNTS_MET,
});

const toId = (id) => new mongoose.Types.ObjectId(String(id));

/**
 * Students at or above `status` in every skill, most passes in the first skill first.
 *
 * @param {object} input
 * @param {unknown[]} input.skillIds at least one
 * @param {string} input.status
 * @param {{ uniquePassed: number, studentId: string } | null} input.after the last
 *   row of the previous page
 * @param {object[]} input.visibility stages that drop students who may not be seen
 * @returns {Promise<{ studentId: unknown, uniquePassed: number, user: object,
 *   profile: object }[]>}
 */
export function findStudentsByEvidence({ skillIds, status, after, limit, visibility }) {
  const [first, ...rest] = skillIds.map(toId);
  const level = { $gte: LEVEL_FOR[status] };
  const match = { skillId: first, level };
  if (after) {
    match.$or = [
      { uniquePassed: { $lt: after.uniquePassed } },
      { uniquePassed: after.uniquePassed, studentId: { $gt: toId(after.studentId) } },
    ];
  }
  const everyOtherSkill = rest.flatMap((skillId, index) => [
    {
      $lookup: {
        from: SkillEvidence.collection.name,
        localField: 'studentId',
        foreignField: 'studentId',
        pipeline: [{ $match: { skillId, level } }, { $project: { _id: 1 } }],
        as: `also${index}`,
      },
    },
    { $match: { [`also${index}`]: { $ne: [] } } },
  ]);

  return SkillEvidence.aggregate([
    { $match: match },
    { $sort: { uniquePassed: -1, studentId: 1 } },
    { $project: { _id: 0, studentId: 1, uniquePassed: 1 } },
    ...everyOtherSkill,
    ...visibility,
    { $limit: limit },
  ]);
}

/** Every skill row of several students, without the work behind them. */
export const rowsOfStudents = (studentIds) =>
  SkillEvidence.find({ studentId: { $in: studentIds } }, { contributions: 0 }).lean();

/** The rows of several students for several skills, in one query. */
export const rowsFor = (studentIds, skillIds) =>
  SkillEvidence.find(
    { studentId: { $in: studentIds }, skillId: { $in: skillIds } },
    { contributions: 0 },
  ).lean();
