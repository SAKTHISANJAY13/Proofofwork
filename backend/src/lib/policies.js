import { OrganizationMember } from '@proofwork/shared/models';
import { ORG_ROLES } from '@proofwork/shared/constants';
import { AppError } from './AppError.js';

/**
 * Resource policies (docs/auth-design.md): who may act on a particular record.
 * Role checks on routes come first; these check ownership of the record itself.
 */

/**
 * Also the answer for an organization that exists but isn't the caller's, so ids
 * can't be probed.
 */
export const organizationNotFound = () => new AppError('NOT_FOUND', 404, 'Organization not found.');

export const organizationNotActive = () =>
  new AppError('ORG_NOT_ACTIVE', 403, 'You need an approved organization to do this.');

export const lastOwner = (message = 'Make another member an owner first.') =>
  new AppError('LAST_OWNER', 409, message);

/**
 * An organization must always keep an owner. Call inside the transaction, AFTER the
 * demotion or removal, and only after guardOrg: the guard stops two such changes from
 * each counting the owner the other one is removing. Throwing rolls the change back.
 */
export async function assertNotLastOwner(orgId, session) {
  const owners = await OrganizationMember.countDocuments({ orgId, role: ORG_ROLES.OWNER }).session(
    session,
  );
  if (owners === 0) throw lastOwner();
}

/**
 * The caller's membership of THIS organization, optionally limited to some roles.
 * Not a member → 404. A member without the role → 403.
 * Pass `session` to check inside a transaction, which is what actually protects a
 * write; a check outside one is only an early refusal.
 */
export async function assertOrgMember(userId, orgId, { roles, session = null } = {}) {
  const membership = await OrganizationMember.findOne({ orgId, userId }).session(session).lean();
  if (!membership) throw organizationNotFound();
  if (roles && !roles.includes(membership.role)) {
    throw new AppError('FORBIDDEN', 403, 'You do not have permission to do this');
  }
  return membership;
}
