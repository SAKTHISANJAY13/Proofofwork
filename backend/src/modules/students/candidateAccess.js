import { StudentProfile, User } from '@proofwork/shared/models';
import { ROLES, USER_STATUS } from '@proofwork/shared/constants';

/**
 * Who an employer may see: an active student who has chosen to be discoverable, as of
 * this request (nothing is cached or copied).
 */

/**
 * Aggregation stages that keep only rows whose student may be seen, adding `user`
 * and `profile`.
 *
 * @param {string} idField the field holding the student's id
 */
export const visibleStudentStages = (idField) => [
  {
    $lookup: {
      from: StudentProfile.collection.name,
      localField: idField,
      foreignField: 'userId',
      pipeline: [
        { $match: { 'visibility.discoverable': true } },
        { $project: { _id: 0, headline: 1, education: 1 } },
      ],
      as: 'profile',
    },
  },
  { $unwind: '$profile' },
  {
    $lookup: {
      from: User.collection.name,
      localField: idField,
      foreignField: '_id',
      pipeline: [
        { $match: { role: ROLES.STUDENT, status: USER_STATUS.ACTIVE } },
        { $project: { _id: 0, fullName: 1 } },
      ],
      as: 'user',
    },
  },
  { $unwind: '$user' },
];

/** @returns {Promise<null | { user: object, profile: object }>} null: not to be seen */
export async function visibleStudent(studentId) {
  const [profile, user] = await Promise.all([
    StudentProfile.findOne(
      { userId: studentId, 'visibility.discoverable': true },
      { headline: 1, bio: 1, location: 1, education: 1, links: 1 },
    ).lean(),
    User.findOne(
      { _id: studentId, role: ROLES.STUDENT, status: USER_STATUS.ACTIVE },
      { fullName: 1 },
    ).lean(),
  ]);
  return profile && user ? { user, profile } : null;
}
