import { useState } from 'react';
import { Link } from 'react-router';
import Button from '../../../components/Button.jsx';
import EvidenceStatusBadge from '../../../components/EvidenceStatusBadge.jsx';
import { formatDate } from '../../../utils/formatDate.js';
import NotesPanel from './NotesPanel.jsx';

const CARD = 'rounded-lg border border-line bg-surface p-5';

/** One shortlist entry. `from` is where the candidate page's way back leads. */
export default function SavedCard({
  entry,
  from,
  selected,
  selectable,
  onSelect,
  onRemove,
  notes,
}) {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(entry.noteCount);

  if (!entry.available) {
    return (
      <li className={`${CARD} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <h3 className="text-base font-semibold">No longer available</h3>
          <p className="mt-1 text-xs text-muted">
            Saved {formatDate(entry.savedAt)}. This candidate can’t be shown now.
          </p>
        </div>
        <Button variant="secondary" onClick={onRemove}>
          Remove from shortlist
        </Button>
      </li>
    );
  }

  const name = entry.fullName;
  const education = [entry.institution, entry.graduationYear].filter(Boolean).join(' · ');
  return (
    <li className={CARD}>
      <h3 className="text-base font-semibold break-words">
        <Link
          to={`/employer/candidates/${entry.studentId}`}
          state={{ from }}
          className="hover:underline"
        >
          {name}
        </Link>
      </h3>
      {entry.headline && <p className="mt-1 text-sm break-words">{entry.headline}</p>}
      {education && <p className="mt-1 text-xs break-words text-muted">{education}</p>}
      <p className="mt-1 text-xs text-muted">
        Saved {formatDate(entry.savedAt)} by {entry.savedBy ?? 'a former member'}
      </p>
      {entry.skills.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No assessed skills yet.</p>
      ) : (
        <ul aria-label={`Assessed skills of ${name}`} className="mt-3 space-y-1">
          {entry.skills.map((skill) => (
            <li key={skill.slug} className="flex flex-wrap items-center gap-x-3 text-sm">
              <span>{skill.name}</span>
              <EvidenceStatusBadge status={skill.status} />
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={selected}
            disabled={!selected && !selectable}
            onChange={(e) => onSelect(e.target.checked)}
          />
          Compare<span className="sr-only"> {name}</span>
        </label>
        <Button
          variant="ghost"
          aria-expanded={open}
          aria-label={`Private notes about ${name} (${count})`}
          onClick={() => setOpen((v) => !v)}
        >
          Private notes ({count})
        </Button>
        <Button variant="ghost" aria-label={`Remove ${name} from the shortlist`} onClick={onRemove}>
          Remove
        </Button>
      </div>
      {/* Hidden rather than removed when closed, so a half-written note survives. */}
      {(open || notes.dirty) && (
        <div className="mt-3 border-t border-line pt-3" hidden={!open}>
          <NotesPanel
            studentId={entry.studentId}
            name={name}
            onDirty={notes.onDirty}
            onCount={setCount}
          />
        </div>
      )}
    </li>
  );
}
