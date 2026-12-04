import { Link } from 'react-router';
import { formatDateTime } from '../../../utils/formatDate.js';
import { AUDIT_LABELS, DETAIL_LABELS, TARGET_LABELS } from '../labels.js';

const link = 'text-accent hover:underline';

function Person({ person }) {
  if (!person) return 'Not recorded';
  return (
    <Link to={`/admin/users/${person.id}`} className={link}>
      {person.fullName ?? 'Unnamed account'}
    </Link>
  );
}

const shown = (value) => (typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value);

/** One audit entry, as the server sends it. */
export default function AuditEntry({ entry }) {
  const { target, details } = entry;
  return (
    <li className="space-y-1 py-3 text-sm">
      <p className="flex flex-wrap justify-between gap-x-3">
        <span className="font-medium">{AUDIT_LABELS[entry.action] ?? entry.action}</span>
        <time dateTime={entry.at} className="text-muted">
          {formatDateTime(entry.at)}
        </time>
      </p>
      <p className="break-words text-muted">
        By <Person person={entry.actor} />
        {entry.subject && (
          <>
            {' '}
            · About <Person person={entry.subject} />
          </>
        )}
      </p>
      {target && (
        <p className="text-xs break-all text-muted">
          {TARGET_LABELS[target.type] ?? target.type} {target.id ?? '(removed)'}
        </p>
      )}
      {Object.entries(details).map(([key, value]) => (
        <p key={key} className="break-words whitespace-pre-line text-muted">
          {DETAIL_LABELS[key] ?? key}: {shown(value)}
        </p>
      ))}
    </li>
  );
}
