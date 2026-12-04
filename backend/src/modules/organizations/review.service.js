import { AuditLog, Organization, OrganizationMember, User } from '@proofwork/shared/models';
import {
  AUDIT_ACTIONS,
  AUDIT_TARGET_TYPES,
  ORG_ROLES,
  ORG_STATUS,
  ROLES,
} from '@proofwork/shared/constants';
import { EMAIL_TEMPLATES } from '@proofwork/shared/queues';
import { escapeRegExp } from '@proofwork/shared/text';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import { decodeCursor, encodeCursor } from '../../lib/cursor.js';
import { organizationNotFound } from '../../lib/policies.js';
import { withTransaction } from '../../lib/transaction.js';
import { guardOrg, recordOrgAudit } from './orgGuard.js';
import {
  toAdminOrganizationDetail,
  toAdminOrganizationSummary,
} from './organizations.serializers.js';

const CURSOR_SCOPE = 'admin-organizations';

/** The admin review actions and the only status each may start from. */
const TRANSITIONS = Object.freeze({
  approve: {
    from: ORG_STATUS.PENDING,
    to: ORG_STATUS.ACTIVE,
    action: AUDIT_ACTIONS.ORG_APPROVED,
    email: EMAIL_TEMPLATES.ORG_APPROVED,
  },
  reject: {
    from: ORG_STATUS.PENDING,
    to: ORG_STATUS.REJECTED,
    action: AUDIT_ACTIONS.ORG_REJECTED,
    email: EMAIL_TEMPLATES.ORG_REJECTED,
  },
  suspend: {
    from: ORG_STATUS.ACTIVE,
    to: ORG_STATUS.SUSPENDED,
    action: AUDIT_ACTIONS.ORG_SUSPENDED,
  },
  reactivate: {
    from: ORG_STATUS.SUSPENDED,
    to: ORG_STATUS.ACTIVE,
    action: AUDIT_ACTIONS.ORG_REACTIVATED,
  },
});

/** Shown to admins as the review history (member changes are not part of it). */
const HISTORY_ACTIONS = [
  AUDIT_ACTIONS.ORG_CREATED,
  AUDIT_ACTIONS.ORG_RESUBMITTED,
  ...Object.values(TRANSITIONS).map((t) => t.action),
];

export function createReviewService({ env, logger, clock = systemClock, emailQueue }) {
  async function getDetail(orgId) {
    const org = await Organization.findById(orgId).lean();
    if (!org) throw organizationNotFound();
    const [memberships, history] = await Promise.all([
      OrganizationMember.find({ orgId }).sort({ createdAt: 1 }).lean(),
      AuditLog.find({
        targetType: AUDIT_TARGET_TYPES.ORGANIZATION,
        targetId: orgId,
        action: { $in: HISTORY_ACTIONS },
      })
        .sort({ at: 1, _id: 1 })
        .lean(),
    ]);
    const users = await User.find({ _id: { $in: memberships.map((m) => m.userId) } })
      .select('fullName email emailVerifiedAt status')
      .lean();
    const byId = new Map(users.map((u) => [String(u._id), u]));
    const members = memberships
      .map((member) => ({ member, user: byId.get(String(member.userId)) }))
      .filter(({ user }) => user);
    return toAdminOrganizationDetail({ org, members, history });
  }

  /**
   * Tell the owners, after the decision has committed. A queue problem doesn't undo
   * or fail the decision: the status is visible in the app either way.
   */
  async function notifyOwners(orgId, template) {
    try {
      const ownerIds = await OrganizationMember.find({ orgId, role: ORG_ROLES.OWNER }).distinct(
        'userId',
      );
      for (const userId of ownerIds) {
        await emailQueue.enqueue({ template, userId: String(userId), orgId: String(orgId) });
      }
    } catch (err) {
      logger.warn(
        { err: err.message, orgId: String(orgId), template },
        'Could not queue the organization email',
      );
    }
  }

  /**
   * One review decision, in one transaction. The organization guard means an owner
   * editing at the same moment is ordered before or after the decision, never mixed
   * into it: if the edit commits first, the retried decision sees the new revision
   * and refuses (P5-11).
   */
  async function decide(kind, adminId, orgId, { revision, reason } = {}) {
    const { from, to, action, email } = TRANSITIONS[kind];
    await withTransaction(async (session) => {
      const org = await guardOrg(orgId, session);
      if (!org) throw organizationNotFound();
      if (org.status !== from) {
        throw new AppError(
          'CONFLICT',
          409,
          `This action needs a ${from} organization; this one is ${org.status}.`,
        );
      }
      if (revision !== undefined && org.revision !== revision) {
        throw new AppError(
          'STALE_REVIEW',
          409,
          'The organization changed after you opened it. Review it again.',
        );
      }
      const now = clock.now();
      await Organization.updateOne(
        { _id: orgId },
        {
          $set: { status: to, reviewedBy: adminId, reviewedAt: now, reviewNote: reason ?? null },
        },
        { session },
      );
      await recordOrgAudit(session, {
        action,
        orgId,
        actor: { id: adminId, role: ROLES.ADMIN },
        details: { revision: org.revision, ...(reason && { reason }) },
        at: now,
      });
    });
    if (email) await notifyOwners(orgId, email);
    return getDetail(orgId);
  }

  return {
    /** The review queue: one status, oldest submission first, optionally by name. */
    async list({ status, q, cursor, limit }) {
      const filter = { status };
      if (q) filter.name = new RegExp(escapeRegExp(q), 'i');
      if (cursor) {
        const { sortValue, id } = decodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, cursor);
        const after = new Date(sortValue);
        filter.$or = [{ submittedAt: { $gt: after } }, { submittedAt: after, _id: { $gt: id } }];
      }
      const rows = await Organization.find(filter)
        .sort({ submittedAt: 1, _id: 1 })
        .limit(limit + 1) // one extra row says whether another page exists
        .lean();
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const nextCursor =
        rows.length > limit
          ? encodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, {
              sortValue: last.submittedAt,
              id: last._id,
            })
          : null;
      return { items: page.map(toAdminOrganizationSummary), meta: { nextCursor, limit } };
    },

    getDetail,
    approve: (adminId, orgId, { revision }) => decide('approve', adminId, orgId, { revision }),
    reject: (adminId, orgId, { revision, reason }) =>
      decide('reject', adminId, orgId, { revision, reason }),
    suspend: (adminId, orgId, { reason }) => decide('suspend', adminId, orgId, { reason }),
    reactivate: (adminId, orgId) => decide('reactivate', adminId, orgId),
  };
}
