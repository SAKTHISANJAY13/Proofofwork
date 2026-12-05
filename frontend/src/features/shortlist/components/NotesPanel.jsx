import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import TextArea from '../../../components/TextArea.jsx';
import { errorMessage } from '../../../services/errors.js';
import { formatDateTime } from '../../../utils/formatDate.js';
import { useOrganization } from '../../organizations/useOrganization.js';
import { shortlistApi } from '../api.js';
import { NOTE_MAX } from '../limits.js';

/** Answers that mean the server won't let this member see the notes. */
const DENIED = new Set([401, 403, 404]);

/**
 * A 401 or 403 is about the member or the organization, not one candidate, so every
 * open panel of that organization hears about it.
 */
const accessLost = new EventTarget();

function Note(props) {
  const { note, canDelete, editing, draft, busy, saving } = props;
  const { onEdit, onDraft, onCancel, onSave, onDelete } = props;
  const who = note.author ?? 'Former member';
  return (
    <li className="space-y-2 py-3">
      <p className="text-xs text-muted">
        {who}
        {note.mine && ' (you)'} · {formatDateTime(note.createdAt)}
        {note.editedAt && ` · edited ${formatDateTime(note.editedAt)}`}
      </p>
      <p className="text-sm break-words whitespace-pre-line">{note.body}</p>
      {editing ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            onSave();
          }}
        >
          <TextArea
            id={`note-${note.id}`}
            label="Edit note"
            maxLength={NOTE_MAX}
            value={draft}
            readOnly={busy}
            onChange={(e) => onDraft(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              loading={saving}
              disabled={busy || !draft.trim() || draft.length > NOTE_MAX}
            >
              Save changes
            </Button>
            <Button variant="ghost" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex gap-2">
          {note.mine && (
            <Button
              id={`edit-${note.id}`}
              variant="ghost"
              disabled={busy}
              onClick={onEdit}
              aria-label={`Edit note by ${who}`}
            >
              Edit
            </Button>
          )}
          {(note.mine || canDelete) && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={onDelete}
              aria-label={`Delete note by ${who}`}
            >
              Delete
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Typed text that can no longer be saved where it was written. It stays on screen, to
 * copy, until the person discards it or leaves (which warns). It is never sent.
 */
function UnsavedText({ id, label, text }) {
  return <TextArea id={id} label={label} value={text} readOnly onChange={() => {}} />;
}

const discardQuestion = 'Discard your unsaved text? This can’t be undone.';

/**
 * The organization's private notes about one shortlisted candidate.
 *
 * What the server last allowed is all that is shown. A 401, 403 or 404 drops every
 * saved note at once, and an answer to a request made before that is ignored. Typed
 * text is kept, read only, and is never sent without the person asking.
 */
function Panel({ orgId, studentId, name, onDirty, onCount }) {
  const { membership } = useOrganization();
  // `notes` are the server's last answer. `denied`: it has since refused them.
  const [view, setView] = useState({ notes: undefined, denied: false, error: null });
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(null); // { id, draft, original }
  const [reading, setReading] = useState(true);
  const [pending, setPending] = useState(null); // 'add' or a note id, while writing
  const [writeError, setWriteError] = useState(null);
  const refusals = useRef(0);
  const reads = useRef(0);
  const busy = useRef(false);
  const { notes, denied, error } = view;

  /** Forget every saved note, including the copy inside an open editor. */
  const deny = useCallback(() => {
    refusals.current += 1;
    setView({ notes: undefined, denied: true, error: null });
    setWriteError(null);
    setEditing((current) =>
      current && current.draft !== current.original ? { ...current, original: null } : null,
    );
  }, []);

  useEffect(() => {
    const heard = (event) => event.detail === orgId && deny();
    accessLost.addEventListener('lost', heard);
    return () => accessLost.removeEventListener('lost', heard);
  }, [orgId, deny]);

  /** A request was refused: drop what is held, here and in the other panels. */
  const refuse = useCallback(
    (failure) => {
      deny();
      if (failure.status !== 404) {
        accessLost.dispatchEvent(new CustomEvent('lost', { detail: orgId }));
      }
    },
    [deny, orgId],
  );

  /** Ask for the list again. Only the newest answer since the last refusal counts. */
  const read = useCallback(
    async ({ signal } = {}) => {
      const mine = ++reads.current;
      const since = refusals.current;
      const current = () =>
        !signal?.aborted && mine === reads.current && since === refusals.current;
      setReading(true);
      try {
        const list = await shortlistApi.notes(orgId, studentId, { signal });
        if (current()) setView({ notes: list, denied: false, error: null });
      } catch (failure) {
        if (!current()) return;
        if (DENIED.has(failure.status)) refuse(failure);
        // Anything else says nothing about access: what is on screen stays.
        else setView((last) => ({ ...last, error: failure }));
      } finally {
        if (!signal?.aborted && mine === reads.current) setReading(false);
      }
    },
    [orgId, studentId, refuse],
  );

  useEffect(() => {
    const controller = new AbortController();
    read({ signal: controller.signal });
    return () => controller.abort();
  }, [read]);

  // Before paint, so the count beside the panel never disagrees with the list.
  useLayoutEffect(() => {
    if (notes) onCount?.(notes.length);
  }, [notes, onCount]);

  // The pressed button often disappears with what it did, or is disabled while the
  // request runs. Say where focus goes next.
  const focusNext = useRef(null); // an element id
  const focusBack = useRef(null); // the element pressed
  useEffect(() => {
    if (pending) return;
    const pressed = focusBack.current;
    focusBack.current = null;
    if (pressed?.isConnected && document.activeElement === document.body) pressed.focus();
    const target = focusNext.current && document.getElementById(focusNext.current);
    if (!target) return;
    focusNext.current = null;
    target.focus();
  });

  const editDirty = Boolean(editing && editing.draft !== editing.original);
  const dirty = Boolean(text.trim()) || editDirty;
  // The note being edited is gone: someone else deleted it.
  const orphaned = Boolean(editing && notes && !notes.some((n) => n.id === editing.id));
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  /**
   * One write at a time. `apply` runs only if nothing was refused while it was away.
   * "Not found" can mean the note or the candidate: reading the list again tells which.
   */
  async function write(key, action, apply) {
    if (busy.current) return;
    busy.current = true;
    focusBack.current = document.activeElement;
    setPending(key);
    setWriteError(null);
    const since = refusals.current;
    try {
      const result = await action();
      if (since === refusals.current) apply(result);
    } catch (failure) {
      if (DENIED.has(failure.status)) {
        refuse(failure);
        if (failure.status === 404) {
          focusNext.current = `new-note-${studentId}`;
          await read();
        }
      } else {
        setWriteError(failure);
        // Shows the newer text; the draft stays in the box.
        if (failure.code === 'STALE_REVISION') await read();
      }
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  /** Change the list on screen; a refused list is never rebuilt from here. */
  const change = (next) =>
    setView((last) => (last.notes ? { ...last, notes: next(last.notes) } : last));

  function discard() {
    if (dirty && !window.confirm(discardQuestion)) return;
    setText('');
    setEditing(null);
  }

  function startEditing(note) {
    if (editDirty && !window.confirm('Discard your unsaved changes to the other note?')) return;
    focusNext.current = `note-${note.id}`;
    setEditing({ id: note.id, draft: note.body, original: note.body });
  }

  function cancelEditing() {
    if (editDirty && !window.confirm('Discard your unsaved changes?')) return;
    focusNext.current = `edit-${editing.id}`;
    setEditing(null);
  }

  function add(event) {
    event.preventDefault();
    write(
      'add',
      () => shortlistApi.addNote(orgId, studentId, text),
      (created) => {
        setText('');
        change((list) => [created, ...list]);
      },
    );
  }

  function save(note) {
    write(
      note.id,
      () =>
        shortlistApi.updateNote(orgId, studentId, note.id, {
          body: editing.draft,
          revision: note.revision,
        }),
      (saved) => {
        focusNext.current = `edit-${note.id}`;
        setEditing(null);
        change((list) => list.map((n) => (n.id === note.id ? saved : n)));
      },
    );
  }

  function remove(note) {
    if (!window.confirm('Delete this note? This can’t be undone.')) return;
    write(
      note.id,
      () => shortlistApi.removeNote(orgId, studentId, note.id),
      () => {
        focusNext.current = `new-note-${studentId}`;
        // Its editor goes with it, whatever had been typed: the question covered the note.
        setEditing((current) => (current?.id === note.id ? null : current));
        change((list) => list.filter((n) => n.id !== note.id));
      },
    );
  }

  if (denied) {
    return (
      <div className="space-y-3">
        <Alert tone="warning" title="These notes can’t be opened now">
          The candidate may no longer be available, or your access may have changed. Saved notes
          aren’t shown meanwhile.
          {dirty &&
            ' What you typed has not been saved. It is kept only on this page: copy it if you need it.'}
        </Alert>
        {text.trim() && (
          <UnsavedText id={`unsaved-new-${studentId}`} label="Unsaved new note" text={text} />
        )}
        {editDirty && (
          <UnsavedText
            id={`unsaved-edit-${studentId}`}
            label="Unsaved changes to a note"
            text={editing.draft}
          />
        )}
        {error && <Alert tone="error">{errorMessage(error)}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" loading={reading} onClick={() => read()}>
            Try again
          </Button>
          {dirty && (
            <Button variant="ghost" onClick={discard}>
              Discard unsaved text
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (!notes) {
    return error && !reading ? (
      <ErrorState title="Couldn't load the notes" error={error} onRetry={() => read()} />
    ) : (
      <Skeleton label="Loading notes…" />
    );
  }
  const busyNow = pending !== null;
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">
        Private to your organization. Students and other organizations never see these.
      </p>
      <form className="space-y-2" onSubmit={add}>
        <TextArea
          id={`new-note-${studentId}`}
          label={`New note about ${name}`}
          maxLength={NOTE_MAX}
          value={text}
          readOnly={busyNow}
          onChange={(e) => setText(e.target.value)}
        />
        <Button
          type="submit"
          loading={pending === 'add'}
          disabled={busyNow || !text.trim() || text.length > NOTE_MAX}
        >
          Add note
        </Button>
      </form>
      {writeError && <Alert tone="error">{errorMessage(writeError)}</Alert>}
      {error && <Alert tone="error">{errorMessage(error)}</Alert>}
      {orphaned && (
        <div className="space-y-2">
          <Alert tone="warning" title="The note you were editing was deleted">
            Your changes were not saved. Copy them if you need them.
          </Alert>
          {editDirty && (
            <UnsavedText
              id={`orphaned-${studentId}`}
              label="Unsaved changes to the deleted note"
              text={editing.draft}
            />
          )}
          <Button variant="ghost" onClick={() => setEditing(null)}>
            {editDirty ? 'Discard these changes' : 'Close'}
          </Button>
        </div>
      )}
      {notes.length === 0 ? (
        <p className="text-sm text-muted">No notes yet.</p>
      ) : (
        <ul aria-label={`Notes about ${name}`} className="divide-y divide-line">
          {notes.map((note) => (
            <Note
              key={note.id}
              note={note}
              canDelete={membership.role === 'OWNER'}
              editing={editing?.id === note.id}
              draft={editing?.draft ?? ''}
              busy={busyNow}
              saving={pending === note.id}
              onEdit={() => startEditing(note)}
              onDraft={(draft) => setEditing((current) => ({ ...current, draft }))}
              onCancel={cancelEditing}
              onSave={() => save(note)}
              onDelete={() => remove(note)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * @param {(dirty: boolean) => void} onDirty for the page's one unsaved-changes guard
 */
export default function NotesPanel(props) {
  const { membership } = useOrganization();
  const orgId = membership.organization.id;
  // Another candidate or organization starts with nothing held.
  return <Panel key={`${orgId}:${props.studentId}`} orgId={orgId} {...props} />;
}
