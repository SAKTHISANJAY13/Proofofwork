import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import Alert from '../../../../components/Alert.jsx';
import Button from '../../../../components/Button.jsx';
import Section from '../../../../components/Section.jsx';
import Select from '../../../../components/Select.jsx';
import TextField from '../../../../components/TextField.jsx';
import { DIFFICULTY_LABELS } from '../../../../components/difficulty.js';
import { useSubmit } from '../../../../hooks/useSubmit.js';
import { useUnsavedChanges } from '../../../../hooks/useUnsavedChanges.js';
import { errorMessage, fieldErrors } from '../../../../services/errors.js';
import TopicPicker from '../../../skills/TopicPicker.jsx';
import { adminChallengesApi } from '../api.js';
import { toFormErrors } from '../draftForm.js';
import { LIMITS, slugProblem, titleProblem } from '../rules.js';
import Form from '../../../../components/Form.jsx';

const EMPTY = { title: '', difficulty: 'EASY', slug: '', topicIds: [] };
const DIFFICULTY_OPTIONS = Object.entries(DIFFICULTY_LABELS).map(([value, label]) => ({
  value,
  label,
}));

/** /admin/challenges/new: enough to create a draft; the rest is written afterwards. */
export default function NewChallengePage() {
  const navigate = useNavigate();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [created, setCreated] = useState(null);
  const [submit, { submitting, error }] = useSubmit(adminChallengesApi.create);
  const dirty = JSON.stringify(form) !== JSON.stringify(EMPTY);

  useUnsavedChanges(
    dirty && !created ? "This challenge hasn't been created yet. Leave anyway?" : null,
  );
  // After the guard above has let go.
  useEffect(() => {
    if (created) {
      navigate(`/admin/challenges/${created}`, { replace: true, state: { notice: 'Created.' } });
    }
  }, [created, navigate]);

  const set = (field) => (eventOrValue) => {
    const value = eventOrValue?.target ? eventOrValue.target.value : eventOrValue;
    setForm((f) => ({ ...f, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  async function onSubmit(event) {
    event.preventDefault();
    const found = {
      title: titleProblem(form.title),
      slug: form.slug ? slugProblem(form.slug) : null,
    };
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;
    const res = await submit({
      title: form.title,
      difficulty: form.difficulty,
      ...(form.slug && { slug: form.slug }),
      ...(form.topicIds.length && { topicIds: form.topicIds }),
    });
    if (res.ok) return setCreated(res.result.id);
    const server = toFormErrors(fieldErrors(res.error));
    // The only conflict on creating is an address that is taken.
    if (res.error.code === 'CONFLICT') server.slug = res.error.message;
    setErrors(server);
  }

  const placed = Object.values(errors).some(Boolean);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link
        to="/admin/challenges"
        className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" /> All challenges
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">New challenge</h1>
      <Section
        title="Start a draft"
        description="Students see nothing until you publish. You add the text and test cases next."
      >
        <Form onSubmit={onSubmit} className="space-y-4">
          {error && !placed && (
            <Alert tone="error" title="Couldn't create the challenge">
              {errorMessage(error)}
            </Alert>
          )}
          <fieldset disabled={submitting} className="min-w-0 space-y-4">
            <TextField
              id="new-title"
              label="Title"
              maxLength={LIMITS.TITLE_MAX}
              value={form.title}
              onChange={set('title')}
              error={errors.title}
            />
            <Select
              id="new-difficulty"
              label="Difficulty"
              hint="Fixed once published."
              className="max-w-xs"
              options={DIFFICULTY_OPTIONS}
              value={form.difficulty}
              onChange={set('difficulty')}
              error={errors.difficulty}
            />
            <TextField
              id="new-slug"
              label="Address (optional)"
              hint="Made from the title if left empty. Fixed once published."
              maxLength={LIMITS.SLUG_MAX}
              value={form.slug}
              onChange={set('slug')}
              error={errors.slug}
            />
            <div className="space-y-2">
              <p className="text-sm font-medium">Topics</p>
              <p className="text-xs text-muted">
                Data Structures &amp; Algorithms is added to every challenge.
              </p>
              <TopicPicker
                id="new-topics"
                keyBy="id"
                max={LIMITS.TOPICS_MAX}
                value={form.topicIds}
                onChange={set('topicIds')}
                error={errors.topicIds}
              />
            </div>
            <Button type="submit" loading={submitting}>
              Create draft
            </Button>
          </fieldset>
        </Form>
      </Section>
    </div>
  );
}
