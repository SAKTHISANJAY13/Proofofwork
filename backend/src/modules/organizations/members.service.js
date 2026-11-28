import { OrganizationMember, User } from '@proofwork/shared/models';
import { AUDIT_ACTIONS, ORG_ROLES, ORG_STATUS, ROLES } from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import {
  assertNotLastOwner,
  assertOrgMember,
  organizationNotActive,
  organizationNotFound,
} from '../../lib/policies.js';
import { withTransaction } from '../../lib/transaction.js';
import { revokeInvitesFrom } from './inviteStore.js';
import { guardOrg, recordOrgAudit } from './orgGuard.js';
import { toMemberView } from './organizations.serializers.js';

const memberNotFound = () => new AppError('NOT_FOUND', 404, 'Member not found.');

export function createMembersService({ clock = systemClock } = {}) {
  const employer = (userId) => ({ id: userId, role: ROLES.EMPLOYER });

  return {
    /** Everyone in the organization, oldest first. Callers must already be members. */
    async list(orgId) {
      const members = await OrganizationMember.find({ orgId })
        .sort({ createdAt: 1, _id: 1 })
        .lean();
      const users = await User.find({ _id: { $in: members.map((m) => m.userId) } })
        .select('fullName email')
        .lean();
      const byId = new Map(users.map((u) => [String(u._id), u]));
      return members
        .filter((m) => byId.has(String(m.userId)))
        .map((m) => toMemberView(m, byId.get(String(m.userId))));
    },

    /** Owner only, ACTIVE organization only (P5-10). */
    async changeRole(actorId, orgId, targetId, role) {
      const member = await withTransaction(async (session) => {
        const org = await guardOrg(orgId, session);
        if (!org) throw organizationNotFound();
        await assertOrgMember(actorId, orgId, { roles: [ORG_ROLES.OWNER], session });
        if (org.status !== ORG_STATUS.ACTIVE) throw organizationNotActive();

        const current = await OrganizationMember.findOne({ orgId, userId: targetId })
          .session(session)
          .lean();
        if (!current) throw memberNotFound();
        if (current.role === role) return current;

        const now = clock.now();
        const updated = await OrganizationMember.findOneAndUpdate(
          { _id: current._id },
          { $set: { role } },
          { session, returnDocument: 'after' },
        ).lean();
        await assertNotLastOwner(orgId, session);
        if (current.role === ORG_ROLES.OWNER) {
          await revokeInvitesFrom(orgId, targetId, { session, at: now });
        }
        await recordOrgAudit(session, {
          action: AUDIT_ACTIONS.ORG_MEMBER_ROLE_CHANGED,
          orgId,
          actor: employer(actorId),
          subjectId: targetId,
          details: { from: current.role, to: role },
          at: now,
        });
        return updated;
      });
      const user = await User.findById(targetId).select('fullName email').lean();
      if (!user) throw memberNotFound(); // deleted their account just after the change
      return toMemberView(member, user);
    },

    /**
     * An owner removes someone, or any member leaves. Allowed in every organization
     * status: reducing access is always safe (P5-10). The last owner stays.
     */
    async remove(actorId, orgId, targetId) {
      await withTransaction(async (session) => {
        if (!(await guardOrg(orgId, session))) throw organizationNotFound();
        const actor = await assertOrgMember(actorId, orgId, { session });
        const leaving = String(actorId) === String(targetId);
        if (!leaving && actor.role !== ORG_ROLES.OWNER) {
          throw new AppError('FORBIDDEN', 403, 'You do not have permission to do this');
        }
        const { deletedCount } = await OrganizationMember.deleteOne(
          { orgId, userId: targetId },
          { session },
        );
        if (deletedCount === 0) throw memberNotFound();
        await assertNotLastOwner(orgId, session);

        const now = clock.now();
        await revokeInvitesFrom(orgId, targetId, { session, at: now });
        await recordOrgAudit(session, {
          action: AUDIT_ACTIONS.ORG_MEMBER_REMOVED,
          orgId,
          actor: employer(actorId),
          subjectId: targetId,
          details: { left: leaving },
          at: now,
        });
      });
    },
  };
}
