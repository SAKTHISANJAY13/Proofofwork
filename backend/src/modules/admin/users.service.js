import {
  AuditLog,
  Organization,
  OrganizationMember,
  Session,
  User,
} from '@proofwork/shared/models';
import {
  AUDIT_ACTIONS,
  AUDIT_TARGET_TYPES,
  ORG_ROLES,
  ROLES,
  USER_STATUS,
} from '@proofwork/shared/constants';
import { escapeRegExp } from '@proofwork/shared/text';
import { AppError } from '../../lib/AppError.js';
import { decodeCursor, encodeCursor } from '../../lib/cursor.js';
import { withTransaction } from '../../lib/transaction.js';
import { guardActiveUser } from '../../lib/userGuard.js';
import { revokeInvitesOfSuspended } from '../organizations/organizations.suspension.js';
import { toAdminUserDetail, toAdminUserView } from './admin.serializers.js';
import { toAuditViews } from './audit.service.js';

const CURSOR_SCOPE = 'admin-users';
const HISTORY_MAX = 20;

const userNotFound = () => new AppError('NOT_FOUND', 404, 'User not found');

const CHANGES = Object.freeze({
  suspend: {
    from: USER_STATUS.ACTIVE,
    to: USER_STATUS.SUSPENDED,
    action: AUDIT_ACTIONS.USER_SUSPENDED,
  },
  reactivate: {
    from: USER_STATUS.SUSPENDED,
    to: USER_STATUS.ACTIVE,
    action: AUDIT_ACTIONS.USER_REACTIVATED,
  },
});

/**
 * The account's organization, and for an owner how many OTHER owners can still sign
 * in: with none, suspending them leaves nobody able to manage it.
 */
async function membershipOf(userId) {
  const member = await OrganizationMember.findOne({ userId }).lean();
  if (!member) return null;
  const [org, otherOwnerIds] = await Promise.all([
    Organization.findById(member.orgId).select('name status').lean(),
    OrganizationMember.find({
      orgId: member.orgId,
      role: ORG_ROLES.OWNER,
      userId: { $ne: userId },
    }).distinct('userId'),
  ]);
  if (!org) return null;
  const otherActiveOwners = await User.countDocuments({
    _id: { $in: otherOwnerIds },
    status: USER_STATUS.ACTIVE,
  });
  return { org, role: member.role, otherActiveOwners };
}

/**
 * Account administration (Phase 13). This module owns no collection: accounts and
 * sessions are changed through the auth service, invitations through organizations.
 */
export function createAdminUsers({ env, clock, auth }) {
  async function detail(userId) {
    const user = await User.findById(userId).lean();
    if (!user) throw userNotFound();
    const [membership, liveSessions, entries] = await Promise.all([
      membershipOf(user._id),
      Session.countDocuments({
        userId: user._id,
        revokedAt: null,
        absoluteExpiresAt: { $gt: clock.now() },
      }),
      AuditLog.find({
        $or: [
          { subjectId: user._id },
          {
            targetType: { $in: [AUDIT_TARGET_TYPES.USER, AUDIT_TARGET_TYPES.STUDENT] },
            targetId: user._id,
          },
        ],
      })
        .sort({ at: -1, _id: -1 })
        .limit(HISTORY_MAX)
        .lean(),
    ]);
    return toAdminUserDetail({
      user,
      membership,
      liveSessions,
      history: await toAuditViews(entries),
    });
  }

  /**
   * One status change and its audit entry, in one transaction. Administrators are
   * never changed here, so the last one can't be locked out.
   */
  async function change(kind, adminId, userId, { reason } = {}) {
    const { from, to, action } = CHANGES[kind];
    await withTransaction(async (session) => {
      await guardActiveUser(adminId, session);
      if (!(await auth.changeAccountStatus(userId, { from, to }, session))) {
        const user = await User.findById(userId).select('role status').session(session).lean();
        if (!user) throw userNotFound();
        if (user.role === ROLES.ADMIN) {
          throw new AppError('FORBIDDEN', 403, 'Administrator accounts can’t be changed here.');
        }
        throw new AppError('CONFLICT', 409, `This account is already ${user.status}.`);
      }
      if (to === USER_STATUS.SUSPENDED) {
        await revokeInvitesOfSuspended(userId, { session, at: clock.now() });
      }
      await AuditLog.create(
        [
          {
            action,
            role: ROLES.ADMIN,
            actorId: adminId,
            targetType: AUDIT_TARGET_TYPES.USER,
            targetId: userId,
            subjectId: userId,
            ...(reason && { details: { reason } }),
            at: clock.now(),
          },
        ],
        { session },
      );
    });
    return detail(userId);
  }

  return {
    /** Newest accounts first. `q` matches part of a name or email address. */
    async list({ q, role, status, cursor, limit }) {
      const and = [];
      if (q) {
        const pattern = new RegExp(escapeRegExp(q), 'i');
        and.push({ $or: [{ fullName: pattern }, { email: pattern }] });
      }
      if (cursor) {
        const { sortValue, id } = decodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, cursor);
        const before = new Date(sortValue);
        and.push({
          $or: [{ createdAt: { $lt: before } }, { createdAt: before, _id: { $lt: id } }],
        });
      }
      const rows = await User.find({
        ...(role && { role }),
        ...(status && { status }),
        ...(and.length && { $and: and }),
      })
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean();
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const nextCursor =
        rows.length > limit
          ? encodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, {
              sortValue: last.createdAt,
              id: last._id,
            })
          : null;
      return { items: page.map(toAdminUserView), meta: { nextCursor, limit } };
    },

    detail,
    suspend: (adminId, userId, body) => change('suspend', adminId, userId, body),
    reactivate: (adminId, userId) => change('reactivate', adminId, userId),
  };
}
