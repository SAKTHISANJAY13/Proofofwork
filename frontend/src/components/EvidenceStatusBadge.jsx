import { CircleCheck, CircleDashed, CircleDot, ClipboardCheck } from 'lucide-react';

/**
 * The single place that maps an evidence status to its label, icon and colour.
 * "Claimed" is deliberately neutral: it is self-declared, not verified. The other
 * states are only ever set by the server (from Phase 9 on).
 */
const STATUSES = {
  CLAIMED: { label: 'Claimed', icon: CircleDashed, className: 'text-muted' },
  ASSESSED: { label: 'Assessed', icon: ClipboardCheck, className: 'text-fg' },
  PARTIALLY_DEMONSTRATED: {
    label: 'Partially demonstrated',
    icon: CircleDot,
    className: 'text-accent-2',
  },
  DEMONSTRATED: { label: 'Demonstrated', icon: CircleCheck, className: 'text-success' },
};

export default function EvidenceStatusBadge({ status }) {
  const { label, icon: Icon, className } = STATUSES[status] ?? STATUSES.CLAIMED;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${className}`}>
      <Icon className="size-3.5" aria-hidden="true" />
      {label}
    </span>
  );
}
