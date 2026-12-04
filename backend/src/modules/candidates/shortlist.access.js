/**
 * What every shortlist and note operation checks, besides the route guards.
 */
import { SavedCandidate } from '@proofwork/shared/models';
import { ORG_STATUS, ROLES, USER_STATUS } from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import {
  assertOrgMember,
  organizationNotActive,
  organizationNotFound,
} from '../../lib/policies.js';
import { withTransaction } from '../../lib/transaction.js';
import { guardActiveUser, lockUser } from '../../lib/userGuard.js';
import { guardOrg } from '../organizations/orgGuard.js';
import { isDiscoverable } from '../students/candidateAccess.js';

/** The same answer as discovery gives: it must not say why. */
export const unavailable = () => new AppError('NOT_FOUND', 404, 'This candidate is not available.');

/**
 * A write for an organization, in one transaction. The organization guard orders it
 * against other shortlist writes, a member being removed, a suspension and the
 * organization being deleted; membership and status are then checked again.
 *
 * @param {(session: object, membership: object) => Promise<unknown>} write must be
 *   safe to run twice
 */
export function asActiveMember(userId, orgId, write) {
  return withTransaction(async (session) => {
    const org = await guardOrg(orgId, session);
    if (!org) throw organizationNotFound();
    const membership = await assertOrgMember(userId, orgId, { session });
    if (org.status !== ORG_STATUS.ACTIVE) throw organizationNotActive();
    await guardActiveUser(userId, session);
    return write(session, membership);
  });
}

/**
 * Before recording anything about a student. Writing their user document makes this
 * conflict with their account deletion, so nothing is left behind by it.
 */
export async function lockCandidate(studentId, session) {
  const match = { role: ROLES.STUDENT, status: USER_STATUS.ACTIVE };
  if (!(await lockUser(studentId, session, { match }))) throw unavailable();
  if (!(await isDiscoverable(studentId, session))) throw unavailable();
}

export async function assertSaved(orgId, studentId, session = null) {
  if (!(await SavedCandidate.exists({ orgId, studentId }).session(session))) throw unavailable();
}
