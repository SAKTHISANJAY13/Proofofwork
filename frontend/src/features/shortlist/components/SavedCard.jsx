import { useState } from 'react';
import { Link } from 'react-router';
import Button from '../../../components/Button.jsx';
import EvidenceStatusBadge from '../../../components/EvidenceStatusBadge.jsx';
import { formatDate } from '../../../utils/formatDate.js';
import NotesPanel from './NotesPanel.jsx';
import { CARD } from '../../../components/styles.js';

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
      <li className={`${CARD} p-5 flex flex-wrap items-center justify-between gap-3`}>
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
    <li className={`${CARD} p-5`}>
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
        <ul aria-label={`Assessed skills of ${name}`} className="mt-3 grid gap-2 sm:grid-cols-2">
          {entry.skills.map((skill) => (
            <li
              key={skill.slug}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md border border-line px-3 py-2 text-sm"
            >
              <span>{skill.name}</span>
              <EvidenceStatusBadge status={skill.status} />
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 border-t border-line pt-3 sm:flex sm:flex-wrap">
        <label className="col-span-2 flex min-h-11 items-center gap-2 text-sm">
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
          className="justify-self-start"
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
