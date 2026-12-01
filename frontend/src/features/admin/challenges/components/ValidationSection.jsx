import { useState } from 'react';
import Alert from '../../../../components/Alert.jsx';
import Button from '../../../../components/Button.jsx';
import CodeBlock from '../../../../components/CodeBlock.jsx';
import Detail from '../../../../components/Detail.jsx';
import Section from '../../../../components/Section.jsx';
import VerdictBadge from '../../../../components/VerdictBadge.jsx';
import { useSubmit } from '../../../../hooks/useSubmit.js';
import { errorMessage } from '../../../../services/errors.js';
import { formatDate, formatDateTime } from '../../../../utils/formatDate.js';
import { formatMemory, formatTime } from '../../../submissions/results.js';
import { adminChallengesApi } from '../api.js';
import { VALIDATION_REASONS, VISIBILITY_LABELS } from '../labels.js';

/** The newest check of the reference solution. */
function Check({ check }) {
  const passed = check.status === 'PASSED';
  return (
    <div className="space-y-4">
      <p className={`text-sm font-medium ${passed ? 'text-success' : 'text-danger'}`}>
        {passed
          ? 'The last check passed.'
          : `The last check failed: ${VALIDATION_REASONS[check.reason] ?? check.reason}`}
      </p>
      <dl className="grid gap-4 sm:grid-cols-2">
        <Detail label="Checked">{formatDateTime(check.finishedAt)}</Detail>
        <Detail label="Compiler">{check.compiler}</Detail>
        {check.maxCpuTimeMs !== null && (
          <Detail label="Slowest test">{formatTime(check.maxCpuTimeMs)}</Detail>
        )}
        {check.maxMemoryKb !== null && (
          <Detail label="Most memory">{formatMemory(check.maxMemoryKb)}</Detail>
        )}
      </dl>
      {check.slow && (
        <Alert tone="warning">
          The reference solution uses more than half the time limit on at least one test. Students
          have little room; consider a higher limit in a new version.
        </Alert>
      )}
      {check.compileOutput && (
        <CodeBlock label="Compiler messages">{check.compileOutput}</CodeBlock>
      )}
      {check.tests.length > 0 && (
        <ol
          aria-label="Reference solution results"
          className="divide-y divide-line rounded-md border border-line"
        >
          {check.tests.map((test) => (
            <li key={test.number} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3">
              <span className="text-sm font-medium">Test {test.number}</span>
              <span className="text-xs text-muted">{VISIBILITY_LABELS[test.visibility]}</span>
              <VerdictBadge verdict={test.verdict} />
              {test.cpuTimeMs !== null && (
                <span className="text-xs text-muted">
                  {formatTime(test.cpuTimeMs)} · {formatMemory(test.memoryKb)}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * Whether students' submissions can be graded against a published version, what the
 * last check found, and a way to ask for another.
 */
export default function ValidationSection({ challengeId, version, onRefresh }) {
  const [request, { submitting, error }] = useSubmit(adminChallengesApi.validate);
  const [asked, setAsked] = useState(false);
  const check = version.validation;

  async function onCheck() {
    setAsked(false);
    const res = await request(challengeId, version.number);
    setAsked(res.ok);
  }

  return (
    <Section title={`Validation of version ${version.number}`}>
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {version.validatedAt
            ? `Validated ${formatDate(version.validatedAt)}. Submissions are graded against it.`
            : 'Not validated yet: submissions stay queued until the reference solution passes every test in the sandbox.'}
        </p>
        {check ? (
          <Check check={check} />
        ) : (
          <p className="text-sm text-muted">
            It hasn’t been checked. A worker with a sandbox checks published versions by itself.
          </p>
        )}
        {!version.validatedAt && (
          <p className="text-sm text-muted">
            A published version can’t be changed. To fix the solution or a test, publish a new
            version.
          </p>
        )}
        {error && <Alert tone="error">{errorMessage(error)}</Alert>}
        {asked && !submitting && (
          <Alert tone="success" title="Check requested">
            The worker runs it shortly. Refresh to see the outcome.
          </Alert>
        )}
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" loading={submitting} onClick={onCheck}>
            {check ? 'Check again' : 'Check now'}
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              setAsked(false);
              onRefresh();
            }}
          >
            Refresh
          </Button>
        </div>
      </div>
    </Section>
  );
}
