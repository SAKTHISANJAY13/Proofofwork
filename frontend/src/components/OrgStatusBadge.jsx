import { CircleCheck, CircleX, Clock, PauseCircle } from 'lucide-react';
import { ORG_STATUS_LABELS } from './orgStatus.js';

/** The single place that gives an organization status its icon and colour. */
const LOOK = {
  PENDING: { icon: Clock, className: 'text-accent-2' },
  ACTIVE: { icon: CircleCheck, className: 'text-success' },
  REJECTED: { icon: CircleX, className: 'text-danger' },
  SUSPENDED: { icon: PauseCircle, className: 'text-warning' },
};

export default function OrgStatusBadge({ status }) {
  const { icon: Icon, className } = LOOK[status] ?? LOOK.PENDING;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${className}`}>
      <Icon className="size-3.5" aria-hidden="true" />
      {ORG_STATUS_LABELS[status] ?? status}
    </span>
  );
}
