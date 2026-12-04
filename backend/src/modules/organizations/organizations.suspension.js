import { OrganizationInvite } from '@proofwork/shared/models';
import { INVITE_STATUS } from '@proofwork/shared/constants';
import { revokeInvitesFrom } from './inviteStore.js';
import { guardOrg } from './orgGuard.js';

/**
 * What suspending an account does to organization data: the invitations it sent stop
 * working, so a suspended account leaves no way in behind it. Reactivating restores
 * none of them. The admin module runs this inside its suspension transaction.
 */
export async function revokeInvitesOfSuspended(userId, { session, at }) {
  // Past its expiry an invitation is already unusable, whatever its status says.
  const live = { expiresAt: { $gt: at } };
  const orgIds = await OrganizationInvite.find({
    invitedBy: userId,
    status: INVITE_STATUS.PENDING,
    ...live,
  })
    .session(session)
    .distinct('orgId');
  for (const orgId of orgIds) {
    // Conflicts with an acceptance running now, so one of the two runs again.
    await guardOrg(orgId, session);
    await revokeInvitesFrom(orgId, userId, { session, at, filter: live });
  }
}
