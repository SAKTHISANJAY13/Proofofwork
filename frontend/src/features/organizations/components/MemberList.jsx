import Button from '../../../components/Button.jsx';
import { formatDate } from '../../../utils/formatDate.js';
import { ROLE_LABELS } from '../roles.js';

/**
 * Everyone in the organization. Owners get controls beside each person; recruiters
 * only read. `busy` is the "userId:action" being saved.
 */
export default function MemberList({ members, currentUserId, can, busy, onChangeRole, onRemove }) {
  const owners = members.filter((m) => m.role === 'OWNER').length;

  return (
    <ul className="divide-y divide-line">
      {members.map((member) => {
        const self = member.userId === currentUserId;
        const nextRole = member.role === 'OWNER' ? 'RECRUITER' : 'OWNER';
        // The only owner can't step down.
        const showRole = can.changeRoles && !(self && owners === 1);
        const showRemove = can.removeMembers && !self;
        const roleLabel = self
          ? 'Step down to recruiter'
          : nextRole === 'OWNER'
            ? 'Make owner'
            : 'Make recruiter';

        return (
          <li
            key={member.userId}
            className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
          >
            <div className="min-w-0">
              <p className="text-sm font-medium break-words">
                {member.fullName}
                {self && <span className="font-normal text-muted"> (you)</span>}
              </p>
              <p className="text-xs break-all text-muted">{member.email}</p>
              <p className="mt-1 text-xs text-muted">
                <span className="text-fg">{ROLE_LABELS[member.role] ?? member.role}</span> · Joined{' '}
                {formatDate(member.joinedAt)}
              </p>
            </div>
            {(showRole || showRemove) && (
              <div className="flex flex-wrap gap-2">
                {showRole && (
                  <Button
                    variant="secondary"
                    className="px-3 py-1.5"
                    loading={busy === `${member.userId}:role`}
                    disabled={Boolean(busy)}
                    aria-label={self ? roleLabel : `${roleLabel}: ${member.fullName}`}
                    onClick={() => onChangeRole(member, nextRole)}
                  >
                    {roleLabel}
                  </Button>
                )}
                {showRemove && (
                  <Button
                    variant="ghost"
                    className="px-3 py-1.5 text-danger"
                    loading={busy === `${member.userId}:remove`}
                    disabled={Boolean(busy)}
                    aria-label={`Remove ${member.fullName}`}
                    onClick={() => onRemove(member)}
                  >
                    Remove
                  </Button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
