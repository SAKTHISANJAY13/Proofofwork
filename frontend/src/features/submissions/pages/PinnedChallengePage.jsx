import { useCallback } from 'react';
import { Link, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import Alert from '../../../components/Alert.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useAuth } from '../../auth/useAuth.js';
import ChallengeContent from '../../challenges/components/ChallengeContent.jsx';
import ChallengeHeader from '../../challenges/components/ChallengeHeader.jsx';
import { submissionsApi } from '../api.js';

const MISSING = new Set(['NOT_FOUND', 'VALIDATION_ERROR']);

function Notice({ challenge }) {
  if (challenge.isCurrent) {
    return <Alert>This is the current version of the challenge.</Alert>;
  }
  if (challenge.status === 'ARCHIVED') {
    return (
      <Alert tone="warning" title="This challenge has been archived">
        You’re reading version {challenge.version}, the one you submitted against.
      </Alert>
    );
  }
  return (
    <Alert tone="warning" title="A newer version has been published">
      You’re reading version {challenge.version}, the one you submitted against.{' '}
      <Link to={`/challenges/${challenge.slug}`} className="text-accent hover:underline">
        Open the current version
      </Link>
    </Alert>
  );
}

function Pinned({ id }) {
  const load = useCallback((options) => submissionsApi.challengeVersion(id, options), [id]);
  const { data: challenge, error, loading, reload } = useResource(load);

  if (MISSING.has(error?.code)) {
    return <h1 className="text-2xl font-semibold tracking-tight">Submission not found</h1>;
  }
  if (!challenge) {
    return loading ? (
      <Spinner label="Loading the challenge…" />
    ) : (
      <ErrorState title="Couldn't load the challenge" error={error} onRetry={reload} />
    );
  }
  return (
    <article className="space-y-6">
      <Notice challenge={challenge} />
      <ChallengeHeader challenge={challenge} />
      <ChallengeContent challenge={challenge} examples={challenge.examples} />
    </article>
  );
}

/** /submissions/:id/challenge: the version a submission was sent for. */
export default function PinnedChallengePage() {
  const { id } = useParams();
  const { user } = useAuth();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link
        to={`/submissions/${id}`}
        className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" /> Back to the submission
      </Link>
      <Pinned key={`${user.id}:${id}`} id={id} />
    </div>
  );
}
