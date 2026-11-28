import { Organization, OrganizationMember } from '@proofwork/shared/models';
import { ORG_STATUS } from '@proofwork/shared/constants';
import { assertOrgMember, organizationNotActive } from '../lib/policies.js';

/**
 * For routes with :orgId. Must run after authenticate, requireRole and validation of
 * the params. Sets req.membership. Services repeat the check inside their
 * transaction, because membership can change between here and the write.
 */
export function requireOrgMember(...roles) {
  return async function orgMemberGuard(req, _res, next) {
    req.membership = await assertOrgMember(req.user.id, req.valid.params.orgId, {
      roles: roles.length ? roles : undefined,
    });
    next();
  };
}

/**
 * The gate for candidate data (used from Phase 11): the caller belongs to an
 * organization that is ACTIVE right now. The organization comes from the caller's
 * own membership, never from the request. Sets req.membership.
 * Chain: authenticate → requireRole('EMPLOYER') → requireVerified → requireActiveOrg.
 */
export async function requireActiveOrg(req, _res, next) {
  const membership = await OrganizationMember.findOne({ userId: req.user.id }).lean();
  const active =
    membership && (await Organization.exists({ _id: membership.orgId, status: ORG_STATUS.ACTIVE }));
  if (!active) return next(organizationNotActive());
  req.membership = membership;
  next();
}
