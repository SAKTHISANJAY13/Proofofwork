import {
  Organization,
  OrganizationInvite,
  OrganizationMember,
  User,
} from '@proofwork/shared/models';
import {
  AUDIT_ACTIONS,
  INVITE_STATUS,
  ORG_LIMITS,
  ORG_ROLES,
  ORG_STATUS,
  ROLES,
} from '@proofwork/shared/constants';
import { decodeKey32, randomToken, seal, sha256 } from '@proofwork/shared/crypto';
import { EMAIL_TEMPLATES } from '@proofwork/shared/queues';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import {
  assertOrgMember,
  organizationNotActive,
  organizationNotFound,
} from '../../lib/policies.js';
import { withTransaction } from '../../lib/transaction.js';
import { guardAccountByEmail, guardActiveUser } from '../../lib/userGuard.js';
import { guardOrg, recordOrgAudit } from './orgGuard.js';
import {
  toInvitePreviewView,
  toInviteView,
  toMembershipView,
} from './organizations.serializers.js';

/**
 * Every unusable invitation (unknown, expired, revoked, used, or from an organization
 * that isn't ACTIVE) gets this one answer (P5-6).
 */
const invalidInvite = () =>
  new AppError('TOKEN_INVALID', 400, 'This invitation is invalid or has expired.');
const inviteExists = () =>
  new AppError('INVITE_EXISTS', 409, 'There is already a pending invitation for this address.');
const alreadyMember = (message = 'You already belong to an organization.') =>
  new AppError('ALREADY_MEMBER', 409, message);

export function createInvitesService({ env, logger, clock = systemClock, emailQueue }) {
  const jobKey = decodeKey32(env.JOB_PAYLOAD_KEY);

  /** The pending, unexpired invitation for a raw token, or null. */
  const findUsable = (token, session = null) =>
    OrganizationInvite.findOne({
      tokenHash: sha256(token),
      status: INVITE_STATUS.PENDING,
      expiresAt: { $gt: clock.now() },
    })
      .session(session)
      .lean();

  function revoke(filter, session) {
    return OrganizationInvite.updateOne(
      { ...filter, status: INVITE_STATUS.PENDING },
      { $set: { status: INVITE_STATUS.REVOKED, revokedAt: clock.now() } },
      { session },
    );
  }

  return {
    /** Invitations that can still be accepted, newest first. */
    async list(orgId) {
      const invites = await OrganizationInvite.find({
        orgId,
        status: INVITE_STATUS.PENDING,
        expiresAt: { $gt: clock.now() },
      })
        .sort({ createdAt: -1, _id: -1 })
        .lean();
      return invites.map(toInviteView);
    },

    /**
     * Invite an address. The answer is the same whether or not that address has an
     * account, is a student or belongs to another organization: an owner learns
     * nothing about people outside their own organization. Those cases are settled
     * when the invitation is accepted.
     */
    async create(actorId, orgId, { email, role }) {
      const token = randomToken();
      let invite;
      try {
        invite = await withTransaction(async (session) => {
          await guardActiveUser(actorId, session);
          const org = await guardOrg(orgId, session);
          if (!org) throw organizationNotFound();
          await assertOrgMember(actorId, orgId, { roles: [ORG_ROLES.OWNER], session });
          if (org.status !== ORG_STATUS.ACTIVE) throw organizationNotActive();

          // Looked up from this organization's members, so the same queries run
          // whether or not the address has an account.
          const memberIds = await OrganizationMember.find({ orgId })
            .session(session)
            .distinct('userId');
          if (await User.exists({ _id: { $in: memberIds }, email }).session(session)) {
            throw alreadyMember('This person is already a member of your organization.');
          }

          // So that this invitation can't survive a deletion of the invited account
          // that is running right now.
          await guardAccountByEmail(email, session);

          const now = clock.now();
          // An expired invitation no longer blocks a new one.
          await OrganizationInvite.updateMany(
            { orgId, email, status: INVITE_STATUS.PENDING, expiresAt: { $lte: now } },
            { $set: { status: INVITE_STATUS.EXPIRED } },
            { session },
          );
          if (
            await OrganizationInvite.exists({
              orgId,
              email,
              status: INVITE_STATUS.PENDING,
            }).session(session)
          ) {
            throw inviteExists();
          }
          const [doc] = await OrganizationInvite.create(
            [
              {
                orgId,
                email,
                role,
                tokenHash: sha256(token),
                invitedBy: actorId,
                expiresAt: new Date(now.getTime() + ORG_LIMITS.INVITE_LIFETIME_MS),
              },
            ],
            { session },
          );
          return doc.toObject();
        });
      } catch (err) {
        if (err?.code === 11000 && err.keyPattern?.email) throw inviteExists();
        throw err;
      }

      // After the commit, so the worker can always find the invitation.
      try {
        await emailQueue.enqueue({
          template: EMAIL_TEMPLATES.ORG_INVITE,
          inviteId: String(invite._id),
          sealedToken: seal(jobKey, token),
        });
      } catch (err) {
        logger.warn(
          { err: err.message, template: EMAIL_TEMPLATES.ORG_INVITE },
          'Failed to enqueue email',
        );
        // Nobody can receive this token, so don't leave it pending.
        await revoke({ _id: invite._id });
        throw new AppError(
          'SERVICE_UNAVAILABLE',
          503,
          'Email delivery is temporarily unavailable. Please try again shortly.',
        );
      }
      return toInviteView(invite);
    },

    /** Owner only, in any status. Another organization's invite id is simply not found. */
    async revoke(actorId, orgId, inviteId) {
      await withTransaction(async (session) => {
        if (!(await guardOrg(orgId, session))) throw organizationNotFound();
        await assertOrgMember(actorId, orgId, { roles: [ORG_ROLES.OWNER], session });
        const { matchedCount } = await revoke({ _id: inviteId, orgId }, session);
        if (matchedCount === 0) throw new AppError('NOT_FOUND', 404, 'Invitation not found.');
      });
    },

    /** What the holder of a link sees before signing in. Changes nothing. */
    async preview(token) {
      const invite = await findUsable(token);
      const org =
        invite &&
        (await Organization.findOne({ _id: invite.orgId, status: ORG_STATUS.ACTIVE }).lean());
      if (!org) throw invalidInvite();
      return toInvitePreviewView({ org, invite });
    },

    /**
     * Join. Needs both the token (proof of receiving the email) and an account with
     * that same address. A refused attempt leaves the invitation usable.
     */
    async accept(userId, token) {
      try {
        return await withTransaction(async (session) => {
          await guardActiveUser(userId, session);
          const invite = await findUsable(token, session);
          if (!invite) throw invalidInvite();
          // Revocation, suspension and other membership changes all write this
          // document, so none of them can slip in between these checks and the insert.
          const org = await guardOrg(invite.orgId, session);
          if (org?.status !== ORG_STATUS.ACTIVE) throw invalidInvite();

          const user = await User.findById(userId).select('email').session(session).lean();
          if (user.email !== invite.email) {
            throw new AppError(
              'INVITE_EMAIL_MISMATCH',
              403,
              'This invitation was sent to a different email address.',
            );
          }
          if (await OrganizationMember.exists({ userId }).session(session)) throw alreadyMember();

          const now = clock.now();
          await OrganizationMember.create([{ orgId: org._id, userId, role: invite.role }], {
            session,
          });
          const { modifiedCount } = await OrganizationInvite.updateOne(
            { _id: invite._id, status: INVITE_STATUS.PENDING },
            { $set: { status: INVITE_STATUS.ACCEPTED, acceptedAt: now, acceptedBy: userId } },
            { session },
          );
          if (modifiedCount !== 1) throw invalidInvite(); // aborts: no membership either
          await recordOrgAudit(session, {
            action: AUDIT_ACTIONS.ORG_MEMBER_JOINED,
            orgId: org._id,
            actor: { id: userId, role: ROLES.EMPLOYER },
            subjectId: userId,
            details: { role: invite.role },
            at: now,
          });
          return toMembershipView(org, invite.role);
        });
      } catch (err) {
        // The unique index is the final word on one organization per account (D1).
        if (err?.code === 11000 && err.keyPattern?.userId) throw alreadyMember();
        throw err;
      }
    },
  };
}
