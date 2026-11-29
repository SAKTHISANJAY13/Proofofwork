import { DIFFICULTY_LABELS } from './difficulty.js';

/** The single place that gives a difficulty its colour. The word carries the meaning. */
const LOOK = { EASY: 'text-success', MEDIUM: 'text-accent-2', HARD: 'text-danger' };

export default function DifficultyBadge({ difficulty }) {
  return (
    <span className={`text-xs font-medium ${LOOK[difficulty] ?? 'text-muted'}`}>
      {DIFFICULTY_LABELS[difficulty] ?? difficulty}
    </span>
  );
}
