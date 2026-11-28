export const ROLE_LABELS = Object.freeze({ OWNER: 'Owner', RECRUITER: 'Recruiter' });

/**
 * Which controls to offer, from the member's role and the organization's status.
 * For what the page shows only: the server decides what is actually allowed
 * (docs/auth-design.md), and these mirror it so no button leads to a refusal.
 */
export function permissionsFor({ role, organization }) {
  const owner = role === 'OWNER';
  const { status } = organization;
  const active = status === 'ACTIVE';
  const underReview = status === 'PENDING' || status === 'REJECTED';
  return {
    owner,
    editDescription: owner && status !== 'SUSPENDED',
    editNameAndWebsite: owner && underReview,
    resubmit: owner && status === 'REJECTED',
    removeMembers: owner, // in every status
    changeRoles: owner && active,
    invite: owner && active,
    manageInvites: owner, // listing and revoking, in every status
  };
}
