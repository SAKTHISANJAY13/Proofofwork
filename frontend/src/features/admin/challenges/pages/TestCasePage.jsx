import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import Alert from '../../../../components/Alert.jsx';
import Button from '../../../../components/Button.jsx';
import ErrorState from '../../../../components/ErrorState.jsx';
import Section from '../../../../components/Section.jsx';
import Spinner from '../../../../components/Spinner.jsx';
import TextArea from '../../../../components/TextArea.jsx';
import { useResource } from '../../../../hooks/useResource.js';
import { useUnsavedChanges } from '../../../../hooks/useUnsavedChanges.js';
import { errorMessage, fieldErrors } from '../../../../services/errors.js';
import { adminChallengesApi } from '../api.js';
import { LIMITS, byteLength, formatBytes, normalizeLines, validateTest } from '../rules.js';
import Form from '../../../../components/Form.jsx';

const EMPTY = { visibility: 'HIDDEN', input: '', expectedOutput: '', explanation: '' };
const VISIBILITIES = [
  ['HIDDEN', 'Hidden', 'Used only for judging. Students never see it.'],
  ['PUBLIC', 'Public example', 'Shown to students on the challenge page, up to 16 KB.'],
];

/** A box for exact test data, which can also be filled from a file on this computer. */
function DataField({ id, label, value, max, error, onChange }) {
  const [problem, setProblem] = useState(null);
  const size = useMemo(() => byteLength(normalizeLines(value)), [value]);

  async function onFile(event) {
    const [file] = event.target.files;
    event.target.value = ''; // so the same file can be chosen again
    if (!file) return;
    // Windows line endings may halve, so allow twice the limit before reading.
    if (file.size > max * 2) return setProblem(`That file is larger than ${formatBytes(max)}.`);
    setProblem(null);
    onChange(normalizeLines(await file.text()));
  }

  return (
    <div className="space-y-2">
      <TextArea
        id={id}
        label={label}
        rows={8}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        wrap="off"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        error={error ?? problem}
        hint={`${formatBytes(size)} of ${formatBytes(max)}. Kept exactly as typed.`}
        style={{ fontFamily: 'var(--font-mono)' }}
      />
      <label className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <span>Load {label.toLowerCase()} from a file</span>
        <input
          type="file"
          accept=".in,.out,.txt,text/plain"
          onChange={onFile}
          className="max-w-full text-xs file:mr-2 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-fg"
        />
      </label>
    </div>
  );
}

function TestForm({ challenge, test }) {
  const navigate = useNavigate();
  const base = test ? { ...test, explanation: test.explanation ?? '' } : EMPTY;
  const [form, setForm] = useState(() => ({
    visibility: base.visibility,
    input: base.input,
    expectedOutput: base.expectedOutput,
    explanation: base.explanation,
  }));
  const [revision, setRevision] = useState(challenge.revision);
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState(null);
  const [gone, setGone] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(null);
  const dirty = Object.keys(form).some((field) => form[field] !== base[field]);
  const isPublic = form.visibility === 'PUBLIC';
  const max = isPublic ? LIMITS.PUBLIC_TEST_BYTES_MAX : LIMITS.TEST_BYTES_MAX;
  const back = `/admin/challenges/${challenge.id}`;

  useUnsavedChanges(dirty && !saved ? "This test case isn't saved. Leave anyway?" : null);
  // After the guard above has let go.
  useEffect(() => {
    if (saved) navigate(back, { state: { notice: saved } });
  }, [saved, navigate, back]);

  const set = (field) => (value) => {
    setForm((f) => ({ ...f, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  /** Someone changed the challenge: keep what was typed, and catch up. */
  async function catchUp() {
    const latest = await adminChallengesApi.get(challenge.id);
    const stillThere = latest.draft && (!test || latest.draft.tests.some((t) => t.id === test.id));
    if (!stillThere) {
      setGone(true);
      return setNotice({
        tone: 'error',
        title: 'Not saved',
        text: test
          ? 'This test case was changed or removed after you opened it. Copy what you need, then start again from the challenge page.'
          : "There's no draft any more. Copy what you need before leaving.",
      });
    }
    setRevision(latest.revision);
    setNotice({
      tone: 'warning',
      title: 'Not saved yet: the challenge changed after you opened it',
      text: 'What you typed is kept. Check it, then save again.',
    });
  }

  async function onSubmit(event) {
    event.preventDefault();
    const found = validateTest(form);
    setErrors(found);
    if (Object.keys(found).length) return;
    const body = {
      revision,
      visibility: form.visibility,
      input: form.input,
      expectedOutput: form.expectedOutput,
      ...(isPublic && { explanation: form.explanation.trim() || null }),
    };
    setSaving(true);
    setNotice(null);
    try {
      if (test) await adminChallengesApi.replaceTest(challenge.id, test.id, body);
      else await adminChallengesApi.addTest(challenge.id, body);
      setSaved(test ? 'The test case was saved.' : 'The test case was added.');
    } catch (error) {
      if (error.code === 'STALE_REVISION') {
        await catchUp().catch((e) => setNotice({ tone: 'error', text: errorMessage(e) }));
      } else {
        const server = fieldErrors(error);
        setErrors(server);
        setNotice({ tone: 'error', title: "Couldn't save", text: errorMessage(error) });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section title={test ? `Test ${test.order}` : 'New test case'}>
      <Form onSubmit={onSubmit} aria-label="Test case" className="space-y-5">
        <fieldset disabled={saving} className="min-w-0 space-y-5">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Who can see it</legend>
            {VISIBILITIES.map(([value, label, description]) => (
              <label key={value} className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="visibility"
                  className="mt-0.5 size-4 accent-accent"
                  checked={form.visibility === value}
                  onChange={() => set('visibility')(value)}
                  aria-describedby={`visibility-${value}`}
                />
                <span>
                  <span className="block">{label}</span>
                  <span id={`visibility-${value}`} className="block text-xs text-muted">
                    {description}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <DataField
            id="test-input"
            label="Input"
            max={max}
            value={form.input}
            onChange={set('input')}
            error={errors.input}
          />
          <DataField
            id="test-output"
            label="Expected output"
            max={max}
            value={form.expectedOutput}
            onChange={set('expectedOutput')}
            error={errors.expectedOutput}
          />
          {isPublic && (
            <TextArea
              id="test-explanation"
              label="Explanation (optional)"
              hint="Markdown, shown under the example."
              maxLength={LIMITS.EXPLANATION_MAX}
              value={form.explanation}
              onChange={(event) => set('explanation')(event.target.value)}
              error={errors.explanation}
            />
          )}
          {notice && (
            <Alert tone={notice.tone} title={notice.title}>
              {notice.text}
            </Alert>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" loading={saving} disabled={gone || (test && !dirty)}>
              {test ? 'Save test case' : 'Add test case'}
            </Button>
            <Link to={back} className="text-sm text-accent hover:underline">
              Cancel
            </Link>
          </div>
        </fieldset>
      </Form>
    </Section>
  );
}

function Loader({ id, testId }) {
  const load = useCallback(
    async (options) => {
      const challenge = await adminChallengesApi.get(id, options);
      const summary = challenge.draft?.tests.find((t) => t.id === testId);
      const test = summary && {
        ...(await adminChallengesApi.testCase(id, challenge.draft.number, testId, options)),
        order: summary.order,
      };
      return { challenge, test };
    },
    [id, testId],
  );
  const { data, error, loading, reload } = useResource(load);

  if (!data) {
    return loading ? (
      <Spinner label="Loading the test case…" />
    ) : (
      <ErrorState title="Couldn't load the test case" error={error} onRetry={reload} />
    );
  }
  if (!data.challenge.draft) {
    return (
      <p className="text-sm text-muted">
        There's no draft. Start a new version from the challenge page to change test cases.
      </p>
    );
  }
  if (testId && !data.test) {
    return <p className="text-sm text-muted">This test case is no longer in the draft.</p>;
  }
  return <TestForm challenge={data.challenge} test={data.test} />;
}

/** /admin/challenges/:id/tests/new and /tests/:testId */
export default function TestCasePage() {
  const { id, testId } = useParams();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link
        to={`/admin/challenges/${id}`}
        className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" /> Back to the challenge
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">
        {testId ? 'Edit test case' : 'Add test case'}
      </h1>
      <Loader key={`${id}:${testId ?? 'new'}`} id={id} testId={testId} />
    </div>
  );
}
