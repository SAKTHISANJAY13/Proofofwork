import { ORG_ROLES, ORG_STATUS } from '@proofwork/shared/constants';

// Members see the reviewer's reason only while it applies.
const NOTE_VISIBLE = new Set([ORG_STATUS.REJECTED, ORG_STATUS.SUSPENDED]);

/** What a member sees of their organization. An allow-list. */
export function toOrganizationView(org) {
  return {
    id: String(org._id),
    name: org.name,
    slug: org.slug,
    website: org.website ?? null,
    description: org.description ?? null,
    status: org.status,
    reviewNote: NOTE_VISIBLE.has(org.status) ? (org.reviewNote ?? null) : null,
    createdAt: org.createdAt,
  };
}

export function toMembershipView(org, role) {
  return { organization: toOrganizationView(org), role };
}

/** A colleague, as members of the same organization see them. */
export function toMemberView(member, user) {
  return {
    userId: String(member.userId),
    fullName: user.fullName,
    email: user.email,
    role: member.role,
    joinedAt: member.createdAt,
  };
}

/** An invitation as the organization's owners see it. Never the token or its hash. */
export function toInviteView(invite) {
  return {
    id: String(invite._id),
    email: invite.email,
    role: invite.role,
    status: invite.status,
    expiresAt: invite.expiresAt,
    createdAt: invite.createdAt,
  };
}

/** "grace@example.com" → "g***@example.com": enough to pick the right account. */
export function maskEmail(email) {
  const at = email.lastIndexOf('@');
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

/** Shown to anyone holding a valid invitation link, before they sign in. */
export function toInvitePreviewView({ org, invite }) {
  return {
    organizationName: org.name,
    role: invite.role,
    emailHint: maskEmail(invite.email),
    expiresAt: invite.expiresAt,
  };
}

/** A row in the admin review list. */
export function toAdminOrganizationSummary(org) {
  return {
    id: String(org._id),
    name: org.name,
    slug: org.slug,
    website: org.website ?? null,
    status: org.status,
    revision: org.revision,
    submittedAt: org.submittedAt,
    createdAt: org.createdAt,
  };
}

/**
 * @param {object} data
 * @param {object} data.org
 * @param {Array<{ member: object, user: object }>} data.members
 * @param {object[]} data.history audit entries, oldest first
 */
export function toAdminOrganizationDetail({ org, members, history }) {
  const owners = members.filter(({ member }) => member.role === ORG_ROLES.OWNER);
  return {
    ...toAdminOrganizationSummary(org),
    description: org.description ?? null,
    reviewNote: org.reviewNote ?? null,
    reviewedAt: org.reviewedAt ?? null,
    owners: owners.map(({ member, user }) => ({
      userId: String(member.userId),
      fullName: user.fullName,
      email: user.email,
      emailVerified: Boolean(user.emailVerifiedAt),
      joinedAt: member.createdAt,
    })),
    // Everyone, to see who can act. Administrators can't change memberships.
    members: members.map(({ member, user }) => ({
      userId: String(member.userId),
      fullName: user.fullName,
      email: user.email,
      role: member.role,
      accountStatus: user.status,
    })),
    history: history.map((entry) => ({
      action: entry.action,
      at: entry.at,
      reason: entry.details?.reason ?? null,
    })),
  };
}
