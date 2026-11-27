import { useEffect, useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Section from '../../../components/Section.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage, fieldErrors } from '../../../services/errors.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A profile section that shows saved data and edits it inline. Each section saves on
 * its own, so a validation error in one never blocks another.
 *
 * @param {object} props
 * @param {() => object} props.createDraft   form state built from the saved profile
 * @param {(draft) => object} props.validate  field → message (empty when valid)
 * @param {(draft, baseline) => object|null} props.toPayload  only changes; null = nothing to save
 * @param {(payload) => Promise<unknown>} props.onSave
 * @param {(id, message: string|null) => void} props.onDirtyChange
 * @param {string} [props.errorPrefix]  server error paths are "<prefix>.<field>"
 * @param {(draft, setField, errors) => React.ReactNode} props.renderForm
 */
export default function EditableSection({
  id,
  title,
  description,
  createDraft,
  validate,
  toPayload,
  onSave,
  onDirtyChange,
  errorPrefix,
  renderForm,
  children,
}) {
  const [edit, setEdit] = useState(null); // { draft, baseline } while editing
  const [errors, setErrors] = useState({});
  const [saved, setSaved] = useState(false);
  const [submit, { submitting, error }, resetSubmit] = useSubmit(onSave);
  const formRef = useRef(null);
  const editButtonRef = useRef(null);
  const wasEditing = useRef(false);

  const editing = edit !== null;
  const dirty = editing && !same(edit.draft, edit.baseline);

  useEffect(() => {
    onDirtyChange(id, dirty ? 'You have unsaved changes. Leave without saving them?' : null);
    return () => onDirtyChange(id, null);
  }, [id, dirty, onDirtyChange]);

  // Move focus into the form when it opens, and back to "Edit" when it closes.
  useEffect(() => {
    if (editing) formRef.current?.querySelector('input, textarea, select')?.focus();
    else if (wasEditing.current) editButtonRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  function open() {
    const baseline = createDraft();
    setEdit({ draft: baseline, baseline });
    setErrors({});
    setSaved(false);
    resetSubmit();
  }

  function cancel() {
    if (dirty && !window.confirm('Discard your unsaved changes?')) return;
    setEdit(null);
  }

  const setField = (field) => (eventOrValue) => {
    const value = eventOrValue?.target ? eventOrValue.target.value : eventOrValue;
    setEdit((e) => ({ ...e, draft: { ...e.draft, [field]: value } }));
  };

  async function onSubmit(event) {
    event.preventDefault();
    const found = validate(edit.draft);
    setErrors(found);
    if (Object.keys(found).length) return;
    const payload = toPayload(edit.draft, edit.baseline);
    if (!payload) return setEdit(null); // nothing changed: no request
    const res = await submit(payload);
    if (res.ok) {
      setEdit(null);
      setSaved(true);
      return;
    }
    const prefix = errorPrefix ? `${errorPrefix}.` : '';
    setErrors(
      Object.fromEntries(
        Object.entries(fieldErrors(res.error)).map(([path, message]) => [
          path.startsWith(prefix) ? path.slice(prefix.length) : path,
          message,
        ]),
      ),
    );
  }

  // Server errors that don't belong to a visible field are shown above the form.
  const unplaced = error && !Object.keys(errors).some((k) => k in (edit?.draft ?? {}));

  return (
    <Section
      title={title}
      description={description}
      actions={
        !editing && (
          <div className="flex items-center gap-3">
            <span role="status" className="text-xs text-success">
              {saved ? 'Saved' : ''}
            </span>
            <button
              ref={editButtonRef}
              type="button"
              onClick={open}
              aria-label={`Edit ${title.toLowerCase()}`}
              className="inline-flex items-center gap-1.5 rounded-md border border-line px-3 py-1.5 text-sm text-fg hover:bg-elevated"
            >
              <Pencil className="size-3.5" aria-hidden="true" />
              Edit
            </button>
          </div>
        )
      }
    >
      {editing ? (
        <form
          ref={formRef}
          onSubmit={onSubmit}
          noValidate
          aria-label={`Edit ${title.toLowerCase()}`}
        >
          {unplaced && (
            <Alert tone="error" title="Couldn't save" className="mb-4">
              {errorMessage(error)}
            </Alert>
          )}
          <fieldset disabled={submitting} className="space-y-4">
            {renderForm(edit.draft, setField, errors)}
            <div className="flex flex-wrap gap-2 pt-1">
              <Button type="submit" loading={submitting}>
                Save
              </Button>
              <Button variant="secondary" onClick={cancel}>
                Cancel
              </Button>
            </div>
          </fieldset>
        </form>
      ) : (
        children
      )}
    </Section>
  );
}
