import { OrganizationMember, User } from '@proofwork/shared/models';

/**
 * Names of those among `userIds` who are members of the organization now. Anyone
 * else (removed, left or deleted) is shown without a name.
 *
 * @returns {Promise<Map<string, string>>} full name by user id
 */
export async function memberNames(orgId, userIds) {
  const members = await OrganizationMember.find(
    { orgId, userId: { $in: userIds.filter(Boolean) } },
    { userId: 1 },
  ).lean();
  const users = await User.find(
    { _id: { $in: members.map((m) => m.userId) } },
    { fullName: 1 },
  ).lean();
  return new Map(users.map((u) => [String(u._id), u.fullName]));
}
