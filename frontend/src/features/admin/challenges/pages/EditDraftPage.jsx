import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import Alert from '../../../../components/Alert.jsx';
import Button from '../../../../components/Button.jsx';
import ErrorState from '../../../../components/ErrorState.jsx';
import Section from '../../../../components/Section.jsx';
import Select from '../../../../components/Select.jsx';
import Spinner from '../../../../components/Spinner.jsx';
import TextArea from '../../../../components/TextArea.jsx';
import TextField from '../../../../components/TextField.jsx';
import { DIFFICULTY_LABELS } from '../../../../components/difficulty.js';
import { useResource } from '../../../../hooks/useResource.js';
import { useUnsavedChanges } from '../../../../hooks/useUnsavedChanges.js';
import { errorMessage, fieldErrors } from '../../../../services/errors.js';
import TopicPicker from '../../../skills/TopicPicker.jsx';
import { adminChallengesApi } from '../api.js';
import MarkdownField from '../components/MarkdownField.jsx';
import { FIELD_LABELS, rebase, toChanges, toForm, toFormErrors } from '../draftForm.js';
import { LIMITS, validateDraft } from '../rules.js';
import Form from '../../../../components/Form.jsx';

const DIFFICULTY_OPTIONS = Object.entries(DIFFICULTY_LABELS).map(([value, label]) => ({
  value,
  label,
}));
const MARKDOWN_FIELDS = [
  ['statement', 'Problem', LIMITS.STATEMENT_MAX],
  ['inputFormat', 'Input', LIMITS.SECTION_MAX],
  ['outputFormat', 'Output', LIMITS.SECTION_MAX],
  ['constraints', 'Constraints', LIMITS.SECTION_MAX],
];
const NO_DRAFT = "There's no draft to edit any more.";

function DraftForm({ initial }) {
  const [state, setState] = useState(() => ({
    form: toForm(initial),
    base: toForm(initial),
    challenge: initial, // as last received: revision, retired skills, status
  }));
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState(null);
  const [saving, setSaving] = useState(false);
  const { form, base, challenge } = state;
  const published = challenge.status !== 'DRAFT';
  const changes = toChanges(form, base);

  useUnsavedChanges(changes ? "Your draft changes aren't saved. Leave anyway?" : null);

  const set = (field) => (eventOrValue) => {
    const value = eventOrValue?.target ? eventOrValue.target.value : eventOrValue;
    setState((s) => ({ ...s, form: { ...s.form, [field]: value } }));
    setErrors((e) => ({ ...e, [field]: undefined }));
    setNotice((n) => (n?.tone === 'success' ? null : n));
  };

  /** Someone saved first: put these edits on top of the latest draft. */
  async function catchUp() {
    const latest = await adminChallengesApi.get(challenge.id);
    if (!latest.draft) return setNotice({ tone: 'error', text: NO_DRAFT });
    const merged = rebase(form, base, toForm(latest));
    setState({ form: merged.form, base: merged.base, challenge: latest });
    setNotice({
      tone: 'warning',
      title: 'Not saved yet: the draft changed after you opened it',
      text: merged.conflicts.length
        ? `Your edits are kept. Someone else also changed: ${merged.conflicts.map((f) => FIELD_LABELS[f]).join(', ')}. Saving replaces their change with yours.`
        : 'Your edits are kept on top of the latest version. Check them, then save again.',
    });
  }

  async function onSubmit(event) {
    event.preventDefault();
    const found = validateDraft(form);
    setErrors(found);
    if (Object.keys(found).length) {
      return setNotice({ tone: 'error', text: 'Fix the fields marked below.' });
    }
    if (!changes) return setNotice({ tone: 'info', text: 'Nothing to save.' });
    setSaving(true);
    setNotice(null);
    try {
      const next = await adminChallengesApi.editDraft(challenge.id, {
        revision: challenge.revision,
        ...changes,
      });
      setState({ form: toForm(next), base: toForm(next), challenge: next });
      setNotice({ tone: 'success', text: 'Draft saved.' });
    } catch (error) {
      if (error.code === 'STALE_REVISION') {
        await catchUp().catch((e) => setNotice({ tone: 'error', text: errorMessage(e) }));
      } else {
        setErrors(toFormErrors(fieldErrors(error)));
        setNotice({ tone: 'error', title: "Couldn't save", text: errorMessage(error) });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Form onSubmit={onSubmit} aria-label="Edit the draft" className="space-y-6">
      <fieldset disabled={saving} className="min-w-0 space-y-6">
        <Section title="Basics">
          <div className="space-y-4">
            <TextField
              id="draft-title"
              label="Title"
              maxLength={LIMITS.TITLE_MAX}
              value={form.title}
              onChange={set('title')}
              error={errors.title}
            />
            <TextField
              id="draft-slug"
              label="Address"
              hint={published ? 'Fixed since the first publication.' : 'Fixed once published.'}
              disabled={published}
              maxLength={LIMITS.SLUG_MAX}
              value={form.slug}
              onChange={set('slug')}
              error={errors.slug}
            />
            <Select
              id="draft-difficulty"
              label="Difficulty"
              hint={
                published
                  ? 'Fixed since the first publication. To change it, archive this challenge and create a new one.'
                  : 'Fixed once published.'
              }
              disabled={published}
              className="max-w-md"
              options={DIFFICULTY_OPTIONS}
              value={form.difficulty}
              onChange={set('difficulty')}
              error={errors.difficulty}
            />
            <div className="space-y-2">
              <p className="text-sm font-medium">Topics</p>
              <p className="text-xs text-muted">
                Data Structures &amp; Algorithms is added to every challenge.
              </p>
              <TopicPicker
                id="draft-topics"
                keyBy="id"
                max={LIMITS.TOPICS_MAX}
                value={form.topicIds}
                extra={challenge.draft.skills}
                onChange={set('topicIds')}
                error={errors.topicIds}
              />
            </div>
          </div>
        </Section>

        <Section title="Text">
          <div className="space-y-5">
            {MARKDOWN_FIELDS.map(([field, label, max]) => (
              <MarkdownField
                key={field}
                id={`draft-${field}`}
                label={label}
                maxLength={max}
                value={form[field]}
                onChange={set(field)}
                error={errors[field]}
              />
            ))}
          </div>
        </Section>

        <Section title="Limits" description="Per test case. Language: C++17.">
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              id="draft-time"
              label="Time limit (ms)"
              type="number"
              inputMode="numeric"
              min={LIMITS.TIME_MS_MIN}
              max={LIMITS.TIME_MS_MAX}
              value={form.timeLimitMs}
              onChange={set('timeLimitMs')}
              error={errors.timeLimitMs}
            />
            <TextField
              id="draft-memory"
              label="Memory limit (MB)"
              type="number"
              inputMode="numeric"
              min={LIMITS.MEMORY_MB_MIN}
              max={LIMITS.MEMORY_MB_MAX}
              value={form.memoryLimitMb}
              onChange={set('memoryLimitMb')}
              error={errors.memoryLimitMb}
            />
          </div>
        </Section>

        <Section
          title="Reference solution"
          description="C++17. Not needed to publish, but submissions wait until it passes every test in the sandbox. Students never see it."
        >
          <TextArea
            id="draft-solution"
            label="Source code"
            rows={12}
            spellCheck={false}
            autoComplete="off"
            value={form.referenceSolution}
            onChange={set('referenceSolution')}
            error={errors.referenceSolution}
            style={{ fontFamily: 'var(--font-mono)' }}
          />
        </Section>

        {notice && (
          <Alert tone={notice.tone} title={notice.title}>
            {notice.text}
          </Alert>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" loading={saving}>
            Save draft
          </Button>
          <Link
            to={`/admin/challenges/${challenge.id}`}
            className="text-sm text-accent hover:underline"
          >
            Back to the challenge
          </Link>
        </div>
      </fieldset>
    </Form>
  );
}

function Editor({ id }) {
  const load = useCallback((options) => adminChallengesApi.get(id, options), [id]);
  const { data: challenge, error, loading, reload } = useResource(load);

  if (!challenge) {
    return loading ? (
      <Spinner label="Loading the draft…" />
    ) : (
      <ErrorState title="Couldn't load the draft" error={error} onRetry={reload} />
    );
  }
  if (!challenge.draft) {
    return (
      <p className="text-sm text-muted">
        {NO_DRAFT} Start a new version from the challenge page first.
      </p>
    );
  }
  return <DraftForm initial={challenge} />;
}

/** /admin/challenges/:id/edit */
export default function EditDraftPage() {
  const { id } = useParams();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link
        to={`/admin/challenges/${id}`}
        className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" /> Back to the challenge
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Edit draft</h1>
      <Editor key={id} id={id} />
    </div>
  );
}
