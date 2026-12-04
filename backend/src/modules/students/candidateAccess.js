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

/**
 * Several students at once, for a list: only those who may be seen are in the map.
 *
 * @returns {Promise<Map<string, { user: object, profile: object }>>} by student id
 */
export async function visibleStudents(studentIds) {
  const [profiles, users] = await Promise.all([
    StudentProfile.find(
      { userId: { $in: studentIds }, 'visibility.discoverable': true },
      { userId: 1, headline: 1, education: 1 },
    ).lean(),
    User.find(
      { _id: { $in: studentIds }, role: ROLES.STUDENT, status: USER_STATUS.ACTIVE },
      { fullName: 1 },
    ).lean(),
  ]);
  const userOf = new Map(users.map((u) => [String(u._id), u]));
  return new Map(
    profiles.flatMap((profile) => {
      const id = String(profile.userId);
      const user = userOf.get(id);
      return user ? [[id, { user, profile }]] : [];
    }),
  );
}

/** For a transaction that records something about a student who must be visible now. */
export async function isDiscoverable(studentId, session) {
  return Boolean(
    await StudentProfile.exists({ userId: studentId, 'visibility.discoverable': true }).session(
      session,
    ),
  );
}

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
