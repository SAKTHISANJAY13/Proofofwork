/** Everything the administration endpoints return is built here, from allow-lists. */

/** An account as an administrator sees it. Never a hash, token or session id. */
export function toAdminUserView(user) {
  return {
    id: String(user._id),
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    status: user.status,
    emailVerified: Boolean(user.emailVerifiedAt),
    createdAt: user.createdAt,
    lastSignInAt: user.lastLoginAt ?? null,
  };
}

/**
 * @param {object} data
 * @param {object} data.user
 * @param {{ org: object, role: string, otherActiveOwners: number } | null} data.membership
 * @param {number} data.liveSessions
 * @param {object[]} data.history audit views, newest first
 */
export function toAdminUserDetail({ user, membership, liveSessions, history }) {
  return {
    ...toAdminUserView(user),
    organization: membership
      ? {
          id: String(membership.org._id),
          name: membership.org.name,
          status: membership.org.status,
          role: membership.role,
          otherActiveOwners: membership.otherActiveOwners,
        }
      : null,
    liveSessions,
    history,
  };
}

/** The only audit details that leave the API. Anything new is hidden until listed here. */
const AUDIT_DETAILS = [
  'reason',
  'reasonRedacted',
  'revision',
  'from',
  'to',
  'role',
  'left',
  'version',
  'change',
  'visibility',
  'scope',
  'marked',
  'rulesVersion',
];

const isScalar = (value) => ['string', 'number', 'boolean'].includes(typeof value);

/**
 * @param {object} entry
 * @param {Map<string, string>} names user id → full name, for accounts that still exist
 */
export function toAuditView(entry, names) {
  const person = (id) => (id ? { id: String(id), fullName: names.get(String(id)) ?? null } : null);
  return {
    id: String(entry._id),
    at: entry.at,
    action: entry.action,
    actor: person(entry.actorId),
    actorRole: entry.role ?? null,
    target: entry.targetType
      ? { type: entry.targetType, id: entry.targetId ? String(entry.targetId) : null }
      : null,
    subject: person(entry.subjectId),
    details: Object.fromEntries(
      AUDIT_DETAILS.filter((key) => isScalar(entry.details?.[key])).map((key) => [
        key,
        entry.details[key],
      ]),
    ),
  };
}

export function toAdminSkillView(skill, view, usage) {
  return {
    ...view,
    retiredAt: skill.retiredAt ?? null,
    aliases: skill.aliases ?? [],
    claims: usage.claims,
    publishedChallenges: usage.publishedChallenges,
    evidenceRows: usage.evidenceRows,
  };
}
