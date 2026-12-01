import { CircleCheck, Clock, LoaderCircle, TriangleAlert } from 'lucide-react';
import { SUBMISSION_STATE_LABELS } from './submissionState.js';

/** The single place that gives a submission state its icon and colour. */
const LOOK = {
  QUEUED: { icon: Clock, className: 'text-accent-2' },
  PROCESSING: { icon: LoaderCircle, className: 'text-accent' },
  COMPLETED: { icon: CircleCheck, className: 'text-success' },
  INTERNAL_ERROR: { icon: TriangleAlert, className: 'text-warning' },
};

export default function SubmissionStateBadge({ state }) {
  const { icon: Icon, className } = LOOK[state] ?? LOOK.QUEUED;
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-medium ${className}`}>
      <Icon className="size-3.5" aria-hidden="true" />
      {SUBMISSION_STATE_LABELS[state] ?? state}
    </span>
  );
}
