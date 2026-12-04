import { Organization, OrganizationInvite, OrganizationMember } from '@proofwork/shared/models';
import { AUDIT_ACTIONS, ORG_ROLES } from '@proofwork/shared/constants';
import { assertNotLastOwner, lastOwner } from '../../lib/policies.js';
import { removeOrganizationShortlist } from '../candidates/shortlist.deletion.js';
import { revokeInvitesFrom } from './inviteStore.js';
import { guardOrg, recordOrgAudit, redactReviewReasons } from './orgGuard.js';

/**
 * What account deletion does to organization data (P5-7). The users module runs
 * these as deletion steps, inside its one transaction.
 */

const BLOCKED_MESSAGE =
  'You are the only owner of an organization that has other members. ' +
  'Make another member an owner, or remove the other members, then delete your account.';

/**
 * Refuse early, before anything is signed out or deleted: the only owner of an
 * organization with other people in it can't leave them without one. (Removing the
 * others works in every status, so deletion is always possible.)
 */
export async function assertCanDeleteAccount({ userId }) {
  const membership = await OrganizationMember.findOne({ userId }).lean();
  if (membership?.role !== ORG_ROLES.OWNER) return;
  const others = await OrganizationMember.find({
    orgId: membership.orgId,
    userId: { $ne: userId },
  })
    .select('role')
    .lean();
  if (others.length && !others.some((m) => m.role === ORG_ROLES.OWNER)) {
    throw lastOwner(BLOCKED_MESSAGE);
  }
}

/**
 * Leave the organization. If this person is its only member, the organization and its
 * invitations go too. The checks are repeated here, behind the organization guard,
 * because members can change after the early check.
 */
export async function removeMembership({ userId, role, session, now }) {
  const membership = await OrganizationMember.findOne({ userId }).session(session).lean();
  if (!membership) return;
  const { orgId } = membership;
  await guardOrg(orgId, session);
  const actor = { id: userId, role };

  const others = await OrganizationMember.countDocuments({
    orgId,
    userId: { $ne: userId },
  }).session(session);
  await OrganizationMember.deleteOne({ _id: membership._id }, { session });

  if (others === 0) {
    await OrganizationInvite.deleteMany({ orgId }, { session });
    await removeOrganizationShortlist(orgId, session);
    await Organization.deleteOne({ _id: orgId }, { session });
    await redactReviewReasons(orgId, session);
    await recordOrgAudit(session, { action: AUDIT_ACTIONS.ORG_DELETED, orgId, actor, at: now });
    return;
  }

  try {
    await assertNotLastOwner(orgId, session);
  } catch (err) {
    if (err.code === 'LAST_OWNER') throw lastOwner(BLOCKED_MESSAGE);
    throw err;
  }
  await revokeInvitesFrom(orgId, userId, { session, at: now });
  await recordOrgAudit(session, {
    action: AUDIT_ACTIONS.ORG_MEMBER_REMOVED,
    orgId,
    actor,
    subjectId: userId,
    details: { left: true },
    at: now,
  });
}

/** Erase what else points at this person: invitations to their address, and their id. */
export async function removeReferences({ userId, email, session }) {
  await OrganizationInvite.deleteMany({ email }, { session });
  await OrganizationInvite.updateMany(
    { invitedBy: userId },
    { $set: { invitedBy: null } },
    { session },
  );
  await OrganizationInvite.updateMany(
    { acceptedBy: userId },
    { $set: { acceptedBy: null } },
    { session },
  );
  await Organization.updateMany(
    { createdBy: userId },
    { $set: { createdBy: null } },
    { session, timestamps: false },
  );
}
