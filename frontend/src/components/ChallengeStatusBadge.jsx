import { Archive, CircleCheck, PencilLine } from 'lucide-react';
import { CHALLENGE_STATUS_LABELS } from './challengeStatus.js';

/** The single place that gives a challenge status its icon and colour. */
const LOOK = {
  DRAFT: { icon: PencilLine, className: 'text-accent-2' },
  PUBLISHED: { icon: CircleCheck, className: 'text-success' },
  ARCHIVED: { icon: Archive, className: 'text-muted' },
};

export default function ChallengeStatusBadge({ status }) {
  const { icon: Icon, className } = LOOK[status] ?? LOOK.DRAFT;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${className}`}>
      <Icon className="size-3.5" aria-hidden="true" />
      {CHALLENGE_STATUS_LABELS[status] ?? status}
    </span>
  );
}
