import { Bug, CircleCheck, CircleX, FileWarning, MemoryStick, Timer } from 'lucide-react';
import { VERDICT_LABELS } from './verdict.js';

/** The single place that gives a verdict its icon and colour. The words carry it. */
const LOOK = {
  ACCEPTED: { icon: CircleCheck, className: 'text-success' },
  WRONG_ANSWER: { icon: CircleX, className: 'text-danger' },
  COMPILATION_ERROR: { icon: FileWarning, className: 'text-warning' },
  TIME_LIMIT_EXCEEDED: { icon: Timer, className: 'text-warning' },
  RUNTIME_ERROR: { icon: Bug, className: 'text-danger' },
  MEMORY_LIMIT_EXCEEDED: { icon: MemoryStick, className: 'text-warning' },
};

export default function VerdictBadge({ verdict }) {
  const { icon: Icon, className } = LOOK[verdict] ?? { icon: CircleX, className: 'text-muted' };
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-medium ${className}`}>
      <Icon className="size-3.5" aria-hidden="true" />
      {VERDICT_LABELS[verdict] ?? verdict}
    </span>
  );
}
