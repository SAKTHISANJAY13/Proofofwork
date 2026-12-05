import { useCallback } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import CodeBlock from '../../../components/CodeBlock.jsx';
import Detail from '../../../components/Detail.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Section from '../../../components/Section.jsx';
import Spinner from '../../../components/Spinner.jsx';
import SubmissionOutcome from '../components/SubmissionOutcome.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDateTime } from '../../../utils/formatDate.js';
import { useAuth } from '../../auth/useAuth.js';
import { LANGUAGE_LABELS } from '../../challenges/constants.js';
import { submissionsApi } from '../api.js';
import EvaluationResult from '../components/EvaluationResult.jsx';
import { ACTIVE_STATES } from '../constants.js';
import { VERDICT_EXPLANATIONS } from '../results.js';
import { useSubmissionPolling } from '../useSubmissionPolling.js';

const EXPLANATIONS = {
  QUEUED: 'Saved and waiting to be evaluated. Nothing has been judged yet.',
  PROCESSING: 'It is being compiled and tested.',
  INTERNAL_ERROR:
    'We couldn’t process this submission because of a problem on our side. It doesn’t count against you.',
};

const MISSING = new Set(['NOT_FOUND', 'VALIDATION_ERROR']);

function Retry({ submission, onStale }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [retry, { submitting, error }] = useSubmit(submissionsApi.retry);

  async function onRetry() {
    const res = await retry(submission.id);
    if (res.ok) navigate(`/submissions/${res.result.id}`);
    else if (res.error.code === 'CONFLICT') onStale();
  }

  if (!user.emailVerified) {
    return <p className="text-sm text-muted">Verify your email address to retry it.</p>;
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        Retrying makes a new submission with the same code, for the same version. It counts toward
        your submission limit.
      </p>
      {error && <Alert tone="error">{errorMessage(error)}</Alert>}
      <Button loading={submitting} onClick={onRetry}>
        Retry submission
      </Button>
    </div>
  );
}

function Submission({ id }) {
  const load = useCallback((options) => submissionsApi.get(id, options), [id]);
  const { data: submission, error, loading, reload, setData } = useResource(load);
  const onStatus = useCallback(
    (status) => {
      setData((current) => ({ ...current, ...status }));
      // The status says it is done; the result comes with the details.
      if (status.state === 'COMPLETED') reload();
    },
    [setData, reload],
  );
  const polling = useSubmissionPolling({
    id,
    active: Boolean(submission) && ACTIVE_STATES.includes(submission.state),
    onStatus,
    onGone: reload,
  });

  if (MISSING.has(error?.code)) {
    return (
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Submission not found</h1>
        <p className="text-sm text-muted">Check the address, or pick one from your submissions.</p>
      </div>
    );
  }
  if (!submission) {
    return loading ? (
      <Spinner label="Loading the submission…" />
    ) : (
      <ErrorState title="Couldn't load the submission" error={error} onRetry={reload} />
    );
  }

  const { challenge } = submission;
  return (
    <article className="space-y-6">
      <header className="space-y-3">
        <h1 className="text-2xl font-semibold tracking-tight break-words">
          {challenge.title ?? challenge.slug}
        </h1>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Detail label="Version">{submission.version}</Detail>
          <Detail label="Language">
            {LANGUAGE_LABELS[submission.language] ?? submission.language}
          </Detail>
          <Detail label="Attempt">{submission.attempt}</Detail>
          <Detail label="Submitted">{formatDateTime(submission.createdAt)}</Detail>
        </dl>
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <Link to={`/submissions/${id}/challenge`} className="text-accent hover:underline">
            Read the version you submitted against
          </Link>
          {challenge.status === 'PUBLISHED' && (
            <Link to={`/challenges/${challenge.slug}`} className="text-accent hover:underline">
              Open the challenge
            </Link>
          )}
          <Link
            to={`/submissions?challenge=${challenge.slug}`}
            className="text-accent hover:underline"
          >
            All submissions for it
          </Link>
        </p>
        {challenge.status === 'ARCHIVED' && (
          <p className="text-sm text-muted">This challenge has since been archived.</p>
        )}
      </header>

      {error && (
        <Alert tone="warning" title="Showing the last loaded version">
          {errorMessage(error)}
        </Alert>
      )}

      <Section title="Status">
        <div className="space-y-3">
          <div aria-live="polite" className="space-y-2">
            <SubmissionOutcome submission={submission} />
            <p className="text-sm text-muted">
              {submission.state === 'COMPLETED'
                ? VERDICT_EXPLANATIONS[submission.verdict]
                : EXPLANATIONS[submission.state]}
            </p>
          </div>
          {polling.problem && (
            <Alert tone="warning" title="Can't check the status right now">
              {errorMessage(polling.problem)} Trying again shortly.
            </Alert>
          )}
          {polling.stopped && (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-muted">Stopped checking for changes.</p>
              <Button variant="secondary" onClick={polling.checkAgain}>
                Check again
              </Button>
            </div>
          )}
          {submission.retryOf && (
            <p className="text-sm">
              <Link
                to={`/submissions/${submission.retryOf}`}
                className="text-accent hover:underline"
              >
                This is a retry of an earlier submission
              </Link>
            </p>
          )}
          {submission.retryId && (
            <p className="text-sm">
              <Link
                to={`/submissions/${submission.retryId}`}
                className="text-accent hover:underline"
              >
                You retried this: open the new submission
              </Link>
            </p>
          )}
          {submission.canRetry && <Retry submission={submission} onStale={reload} />}
        </div>
      </Section>

      {submission.evaluation && <EvaluationResult submission={submission} />}
      {submission.state === 'COMPLETED' && !submission.evaluation && (
        <Section title="Result">
          {loading ? (
            <Spinner label="Loading the result…" />
          ) : (
            <ErrorState title="Couldn't load the result" error={error} onRetry={reload} />
          )}
        </Section>
      )}

      <Section title="Your code" description="Only you can see it.">
        <CodeBlock label="Source code">{submission.sourceCode}</CodeBlock>
      </Section>
    </article>
  );
}

/** /submissions/:id */
export default function SubmissionDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link
        to="/submissions"
        className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" /> Your submissions
      </Link>
      <Submission key={`${user.id}:${id}`} id={id} />
    </div>
  );
}
