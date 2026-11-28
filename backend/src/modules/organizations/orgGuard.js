import { AuditLog, Organization } from '@proofwork/shared/models';
import { AUDIT_TARGET_TYPES } from '@proofwork/shared/constants';

/**
 * Concurrency guard, the FIRST organization operation in every transaction that
 * changes an organization's details, status, members or invites. It writes to the
 * organization's own document, so two such transactions on one organization
 * write-conflict: MongoDB retries the later one, which then sees the other's
 * committed result.
 *
 * Why reading isn't enough: two owners could each remove the other. Each transaction
 * would count two owners in its own snapshot, delete a different document, and both
 * would commit, leaving no owner.
 *
 * Returns the current organization, or null if it no longer exists.
 */
export function guardOrg(orgId, session) {
  return Organization.findOneAndUpdate(
    { _id: orgId },
    { $inc: { membershipVersion: 1 } },
    { session, returnDocument: 'after', timestamps: false },
  ).lean();
}

/**
 * Review reasons are free text and may describe people. Call in the transaction that
 * permanently deletes an organization: the text is erased, while each event keeps its
 * action, time, actor and revision, plus a note that a reason was removed.
 */
export function redactReviewReasons(orgId, session) {
  return AuditLog.updateMany(
    {
      targetType: AUDIT_TARGET_TYPES.ORGANIZATION,
      targetId: orgId,
      'details.reason': { $exists: true },
    },
    { $unset: { 'details.reason': 1 }, $set: { 'details.reasonRedacted': true } },
    { session },
  );
}

/** Audit an organization event inside the transaction that made it. Never pass emails. */
export function recordOrgAudit(session, { action, orgId, actor, subjectId, details, at }) {
  return AuditLog.create(
    [
      {
        action,
        role: actor.role,
        actorId: actor.id,
        targetType: AUDIT_TARGET_TYPES.ORGANIZATION,
        targetId: orgId,
        subjectId,
        details,
        at,
      },
    ],
    { session },
  );
}
