import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Spinner from '../../../components/Spinner.jsx';
import SubmissionOutcome from '../components/SubmissionOutcome.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDateTime } from '../../../utils/formatDate.js';
import { useAuth } from '../../auth/useAuth.js';
import { LANGUAGE_LABELS, SLUG_PATTERN } from '../../challenges/constants.js';
import { submissionsApi } from '../api.js';
import { testsPassed } from '../results.js';

function Results({ challenge }) {
  const load = useCallback((options) => submissionsApi.list({ challenge }, options), [challenge]);
  const { data: results, error, loading, reload, setData } = useResource(load);
  const [loadMore, more] = useSubmit(submissionsApi.list);

  async function onMore() {
    const res = await loadMore({ challenge, cursor: results.nextCursor });
    if (!res.ok) return;
    setData((current) => ({
      items: [...current.items, ...res.result.items],
      nextCursor: res.result.nextCursor,
    }));
  }

  if (!results) {
    return loading ? (
      <Spinner label="Loading your submissions…" />
    ) : (
      <ErrorState title="Couldn't load your submissions" error={error} onRetry={reload} />
    );
  }
  if (results.items.length === 0) {
    return (
      <p className="text-sm text-muted">
        {challenge
          ? 'You haven’t submitted anything for this challenge.'
          : 'You haven’t submitted anything yet.'}{' '}
        <Link
          to={challenge ? `/challenges/${challenge}` : '/challenges'}
          className="text-accent hover:underline"
        >
          {challenge ? 'Open the challenge' : 'Browse challenges'}
        </Link>
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {error && (
        <Alert tone="warning" title="Showing the last loaded list">
          {errorMessage(error)}
        </Alert>
      )}
      <ul
        aria-label="Submissions"
        className="divide-y divide-line rounded-lg border border-line bg-surface"
      >
        {results.items.map((submission) => (
          <li key={submission.id}>
            <Link
              to={`/submissions/${submission.id}`}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 py-4 hover:bg-elevated"
            >
              <span className="min-w-0">
                <span className="block text-sm font-medium break-words">
                  {submission.challenge.title ?? submission.challenge.slug}
                </span>
                <span className="block text-xs text-muted">
                  Version {submission.version} ·{' '}
                  {LANGUAGE_LABELS[submission.language] ?? submission.language}
                  {submission.attempt > 1 && ` · Attempt ${submission.attempt}`} ·{' '}
                  {formatDateTime(submission.createdAt)}
                </span>
              </span>
              {/* Below the title on a narrow screen, so left-aligned there. */}
              <span className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
                <SubmissionOutcome submission={submission} />
                {submission.testsTotal !== null && submission.testsTotal !== undefined && (
                  <span className="text-xs text-muted">
                    {testsPassed(submission.testsPassed, submission.testsTotal)}
                  </span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {more.error && <Alert tone="error">{errorMessage(more.error)}</Alert>}
      {results.nextCursor && (
        <Button variant="secondary" loading={more.submitting} onClick={onMore}>
          Load more
        </Button>
      )}
    </div>
  );
}

function History() {
  const [params] = useSearchParams();
  const requested = params.get('challenge');
  const challenge = requested && SLUG_PATTERN.test(requested) ? requested : null;
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Your submissions</h1>
        <p className="text-sm text-muted">Newest first. Open one to see its result.</p>
        {challenge && (
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span className="break-all text-muted">Only “{challenge}”.</span>
            <Link to="/submissions" className="text-accent hover:underline">
              Show all submissions
            </Link>
          </p>
        )}
      </header>
      <Results key={challenge ?? ''} challenge={challenge} />
    </div>
  );
}

/** /submissions: the student's history, optionally for one challenge (?challenge=). */
export default function SubmissionListPage() {
  const { user } = useAuth();
  return <History key={user.id} />;
}
