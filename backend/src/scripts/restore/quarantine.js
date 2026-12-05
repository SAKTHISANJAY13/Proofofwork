/**
 * The first step on a restored database, before anything serves it
 * (docs/backup-recovery.md). A restore brings back access that had been taken away,
 * and nothing in the database says what was. So all of it is withdrawn: people sign
 * in again, ask for new links and turn sharing back on.
 *
 * It does NOT bring back deletions, password changes or suspensions made after the
 * backup. Those need the deletion ledger, which is not built.
 */
import {
  AuthToken,
  OrganizationInvite,
  RefreshToken,
  Session,
  SkillInsight,
  StudentProfile,
} from '@proofwork/shared/models';
import { INVITE_STATUS } from '@proofwork/shared/constants';

/** Safe to repeat. @returns {Promise<Record<string, number>>} counts only */
export async function quarantineRestoredData({ now }) {
  const removed = async (model) => (await model.collection.deleteMany({})).deletedCount;
  const sessions = await removed(Session);
  const refreshTokens = await removed(RefreshToken);
  const authTokens = await removed(AuthToken);
  // Stored AI analyses, and with them the consent that may since have been withdrawn.
  const insights = await removed(SkillInsight);
  const invites = await OrganizationInvite.updateMany(
    { status: INVITE_STATUS.PENDING },
    { $set: { status: INVITE_STATUS.REVOKED, revokedAt: now } },
  );
  const profiles = await StudentProfile.updateMany(
    { $or: [{ publicLink: { $ne: null } }, { 'visibility.discoverable': true }] },
    { $set: { publicLink: null, 'visibility.discoverable': false } },
    { timestamps: false },
  );
  return {
    sessions,
    refreshTokens,
    authTokens,
    insights,
    invitesRevoked: invites.modifiedCount,
    profilesMadePrivate: profiles.modifiedCount,
  };
}
