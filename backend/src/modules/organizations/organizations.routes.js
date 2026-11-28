import { Router } from 'express';
import { ORG_ROLES, ROLES } from '@proofwork/shared/constants';
import { requireRole, requireVerified } from '../../middleware/authorize.js';
import { requireOrgMember } from '../../middleware/organization.js';
import { validate } from '../../middleware/validate.js';
import {
  adminListQuery,
  adminOrgIdParams,
  approveSchema,
  changeRoleSchema,
  createInviteSchema,
  createOrganizationSchema,
  emptyBodySchema,
  inviteParams,
  inviteTokenSchema,
  memberParams,
  orgIdParams,
  rejectSchema,
  suspendSchema,
  updateOrganizationSchema,
} from './organizations.validators.js';

/**
 * /api/organizations: EMPLOYER only. A :orgId is never trusted on its own: it must
 * be the caller's organization, otherwise 404 (checked before the body is read).
 */
export function createOrganizationsRouter({
  organizations,
  members,
  invites,
  authenticate,
  limits,
}) {
  const router = Router();
  router.use(authenticate, requireRole(ROLES.EMPLOYER));
  const params = validate({ params: orgIdParams });
  const asMember = requireOrgMember();
  const asOwner = requireOrgMember(ORG_ROLES.OWNER);

  router.post(
    '/',
    requireVerified,
    validate({ body: createOrganizationSchema }),
    limits.orgSubmitUser,
    organizations.create,
  );
  router.get('/me', organizations.getMine);
  router.patch(
    '/:orgId',
    params,
    asOwner,
    validate({ body: updateOrganizationSchema }),
    organizations.update,
  );
  router.post(
    '/:orgId/resubmit',
    params,
    asOwner,
    validate({ body: emptyBodySchema }),
    limits.orgSubmitUser,
    organizations.resubmit,
  );

  router.get('/:orgId/members', params, asMember, members.list);
  router.patch(
    '/:orgId/members/:userId',
    validate({ params: memberParams }),
    asOwner,
    validate({ body: changeRoleSchema }),
    members.changeRole,
  );
  // An owner removes anyone; a member removes themselves (leaves).
  router.delete(
    '/:orgId/members/:userId',
    validate({ params: memberParams }),
    asMember,
    members.remove,
  );

  router.get('/:orgId/invites', params, asOwner, invites.list);
  router.post(
    '/:orgId/invites',
    params,
    asOwner,
    requireVerified,
    validate({ body: createInviteSchema }),
    limits.orgInvite, // keyed by the organization asOwner verified
    invites.create,
  );
  router.delete(
    '/:orgId/invites/:inviteId',
    validate({ params: inviteParams }),
    asOwner,
    invites.revoke,
  );
  return router;
}

/** /api/invites: the receiving end of an invitation. */
export function createInvitesRouter({ invites, authenticate, limits }) {
  const router = Router();
  // Public: the token is the credential, and it only reveals the invitation itself.
  router.post(
    '/preview',
    limits.invitePreviewIp,
    validate({ body: inviteTokenSchema }),
    invites.preview,
  );
  router.post(
    '/accept',
    authenticate,
    requireRole(ROLES.EMPLOYER),
    requireVerified,
    validate({ body: inviteTokenSchema }),
    limits.inviteAcceptUser,
    invites.accept,
  );
  return router;
}

/** /api/admin/organizations: ADMIN only. Reviewing never changes membership. */
export function createReviewRouter({ controller: c, authenticate }) {
  const router = Router();
  router.use(authenticate, requireRole(ROLES.ADMIN));
  const params = validate({ params: adminOrgIdParams });

  router.get('/', validate({ query: adminListQuery }), c.list);
  router.get('/:id', params, c.detail);
  router.post('/:id/approve', params, validate({ body: approveSchema }), c.approve);
  router.post('/:id/reject', params, validate({ body: rejectSchema }), c.reject);
  router.post('/:id/suspend', params, validate({ body: suspendSchema }), c.suspend);
  router.post('/:id/reactivate', params, validate({ body: emptyBodySchema }), c.reactivate);
  return router;
}
