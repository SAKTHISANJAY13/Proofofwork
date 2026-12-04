import { useCallback, useEffect, useState } from 'react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import TextArea from '../../../components/TextArea.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDateTime } from '../../../utils/formatDate.js';
import { useOrganization } from '../../organizations/useOrganization.js';
import { shortlistApi } from '../api.js';
import { NOTE_MAX } from '../limits.js';

function Note({ note, canDelete, editing, draft, onEdit, onDraft, onCancel, onSave, onDelete }) {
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
            onChange={(e) => onDraft(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!draft.trim() || draft.length > NOTE_MAX}>
              Save changes
            </Button>
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex gap-2">
          {note.mine && (
            <Button variant="ghost" onClick={onEdit} aria-label={`Edit note by ${who}`}>
              Edit
            </Button>
          )}
          {(note.mine || canDelete) && (
            <Button variant="ghost" onClick={onDelete} aria-label={`Delete note by ${who}`}>
              Delete
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The organization's private notes about one shortlisted candidate.
 *
 * @param {(dirty: boolean) => void} onDirty for the page's one unsaved-changes guard
 */
export default function NotesPanel({ studentId, name, onDirty, onCount }) {
  const { membership } = useOrganization();
  const orgId = membership.organization.id;
  const load = useCallback(
    (options) => shortlistApi.notes(orgId, studentId, options),
    [orgId, studentId],
  );
  const { data: notes, error, loading, reload, setData } = useResource(load);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(null); // { id, draft }
  const [write, writing] = useSubmit((action) => action());

  const original = notes?.find((n) => n.id === editing?.id)?.body;
  const dirty = Boolean(text.trim()) || Boolean(editing && editing.draft !== original);
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  const change = (next) => {
    setData(next);
    onCount?.(next.length);
  };

  async function add(event) {
    event.preventDefault();
    const res = await write(() => shortlistApi.addNote(orgId, studentId, text));
    if (!res.ok) return;
    setText('');
    change([res.result, ...notes]);
  }

  async function save(note) {
    const res = await write(() =>
      shortlistApi.updateNote(orgId, studentId, note.id, {
        body: editing.draft,
        revision: note.revision,
      }),
    );
    if (res.ok) {
      setEditing(null);
      change(notes.map((n) => (n.id === note.id ? res.result : n)));
    } else if (res.error.code === 'STALE_REVISION') {
      reload(); // shows the newer text; the draft stays in the box
    }
  }

  async function remove(note) {
    if (!window.confirm('Delete this note? This can’t be undone.')) return;
    const res = await write(() => shortlistApi.removeNote(orgId, studentId, note.id));
    if (res.ok) change(notes.filter((n) => n.id !== note.id));
  }

  if (!notes) {
    return loading ? (
      <Skeleton label="Loading notes…" />
    ) : (
      <ErrorState title="Couldn't load the notes" error={error} onRetry={reload} />
    );
  }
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
          onChange={(e) => setText(e.target.value)}
        />
        <Button
          type="submit"
          loading={writing.submitting}
          disabled={!text.trim() || text.length > NOTE_MAX}
        >
          Add note
        </Button>
      </form>
      {writing.error && <Alert tone="error">{errorMessage(writing.error)}</Alert>}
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
              onEdit={() => setEditing({ id: note.id, draft: note.body })}
              onDraft={(draft) => setEditing({ id: note.id, draft })}
              onCancel={() => setEditing(null)}
              onSave={() => save(note)}
              onDelete={() => remove(note)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
