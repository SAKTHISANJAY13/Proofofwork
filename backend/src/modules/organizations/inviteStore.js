import { OrganizationInvite } from '@proofwork/shared/models';
import { INVITE_STATUS } from '@proofwork/shared/constants';

/**
 * A departing, demoted or suspended owner must not keep a way back in: the pending invites they
 * sent stop working (P5-9). Call inside the same transaction as the change.
 */
export function revokeInvitesFrom(orgId, userId, { session, at, filter = {} }) {
  return OrganizationInvite.updateMany(
    { orgId, invitedBy: userId, status: INVITE_STATUS.PENDING, ...filter },
    { $set: { status: INVITE_STATUS.REVOKED, revokedAt: at } },
    { session },
  );
}
