import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import Alert from '../../../../components/Alert.jsx';
import Section from '../../../../components/Section.jsx';
import { adminChallengesApi as api } from '../api.js';
import { VISIBILITY_LABELS } from '../labels.js';
import { LIMITS, formatBytes } from '../rules.js';
import { linkButton, refusalNotice } from './shared.js';

const iconButton =
  'inline-flex size-9 items-center justify-center rounded-md border border-line text-fg hover:bg-elevated disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:min-w-11';

/** The first characters of a test's data, on one line. */
const Preview = ({ label, text }) => (
  <p className="truncate text-xs text-muted">
    {label}: <code className="font-mono">{text.replace(/\n/g, '↵') || '(empty)'}</code>
  </p>
);

/**
 * The tests of the draft (editable) or, without a draft, of the published version.
 * Order is the order they will run in.
 */
export default function TestList({ challenge, onChanged, onOutOfDate }) {
  const { id, revision, draft, current } = challenge;
  const version = draft ?? current;
  const editable = Boolean(draft);
  const tests = version.tests;
  const publicCount = tests.filter((t) => t.visibility === 'PUBLIC').length;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const moved = useRef(null);

  // Keep the keyboard on the test that was just moved.
  useEffect(() => {
    if (!moved.current || busy) return;
    const { testId, direction } = moved.current;
    moved.current = null;
    const wanted = document.getElementById(`move-${direction}-${testId}`);
    const other = direction === 'up' ? 'down' : 'up';
    (wanted?.disabled ? document.getElementById(`move-${other}-${testId}`) : wanted)?.focus();
  }, [tests, busy]);

  async function change(action) {
    setBusy(true);
    setNotice(null);
    try {
      onChanged(await action());
    } catch (error) {
      moved.current = null;
      setNotice(refusalNotice(error));
      onOutOfDate();
    } finally {
      setBusy(false);
    }
  }

  function move(index, step) {
    const ids = tests.map((t) => t.id);
    [ids[index], ids[index + step]] = [ids[index + step], ids[index]];
    moved.current = { testId: tests[index].id, direction: step < 0 ? 'up' : 'down' };
    change(() => api.reorderTests(id, revision, ids));
  }

  function remove(test) {
    const question = `Remove test ${test.order} (${VISIBILITY_LABELS[test.visibility].toLowerCase()}) from the draft?`;
    if (window.confirm(question)) change(() => api.removeTest(id, test.id, revision));
  }

  return (
    <Section
      title="Test cases"
      description={
        editable
          ? `Draft version ${version.number}. Public tests are shown to students as examples; hidden ones never are.`
          : `Published version ${version.number}. Start a new version to change them.`
      }
      actions={
        editable &&
        tests.length < LIMITS.TESTS_MAX && (
          <Link to={`/admin/challenges/${id}/tests/new`} className={linkButton}>
            <Plus className="size-4" aria-hidden="true" /> Add a test case
          </Link>
        )
      }
    >
      <div className="space-y-4">
        {notice && (
          <Alert tone={notice.tone} title={notice.title}>
            {notice.text}
          </Alert>
        )}
        <p className="text-sm text-muted">
          {tests.length} of {LIMITS.TESTS_MAX} · {publicCount} public, {tests.length - publicCount}{' '}
          hidden
        </p>
        {tests.length > 0 && (
          <ol
            aria-label="Test cases"
            className="divide-y divide-line rounded-md border border-line"
          >
            {tests.map((test, index) => (
              <li key={test.id} className="flex flex-wrap items-center gap-3 p-3">
                <div className="min-w-0 flex-1 basis-56 space-y-1">
                  <p className="text-sm">
                    <span className="font-medium">Test {test.order}</span>{' '}
                    <span
                      className={test.visibility === 'PUBLIC' ? 'text-accent' : 'text-accent-2'}
                    >
                      · {VISIBILITY_LABELS[test.visibility]}
                    </span>{' '}
                    <span className="text-xs text-muted">
                      · {formatBytes(test.inputBytes)} in, {formatBytes(test.outputBytes)} out
                    </span>
                  </p>
                  <Preview label="Input" text={test.inputPreview} />
                  <Preview label="Output" text={test.outputPreview} />
                </div>
                {editable && (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      id={`move-up-${test.id}`}
                      className={iconButton}
                      disabled={busy || index === 0}
                      onClick={() => move(index, -1)}
                      aria-label={`Move test ${test.order} up`}
                    >
                      <ArrowUp className="size-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      id={`move-down-${test.id}`}
                      className={iconButton}
                      disabled={busy || index === tests.length - 1}
                      onClick={() => move(index, 1)}
                      aria-label={`Move test ${test.order} down`}
                    >
                      <ArrowDown className="size-4" aria-hidden="true" />
                    </button>
                    <Link
                      to={`/admin/challenges/${id}/tests/${test.id}`}
                      className={iconButton}
                      aria-label={`Edit test ${test.order}`}
                    >
                      <Pencil className="size-4" aria-hidden="true" />
                    </Link>
                    <button
                      type="button"
                      className={iconButton}
                      disabled={busy}
                      onClick={() => remove(test)}
                      aria-label={`Remove test ${test.order}`}
                    >
                      <Trash2 className="size-4 text-danger" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </Section>
  );
}
