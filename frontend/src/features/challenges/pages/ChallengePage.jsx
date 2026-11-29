import { useCallback } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import Alert from '../../../components/Alert.jsx';
import Detail from '../../../components/Detail.jsx';
import DifficultyBadge from '../../../components/DifficultyBadge.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { errorMessage } from '../../../services/errors.js';
import { useAuth } from '../../auth/useAuth.js';
import { challengesApi } from '../api.js';
import ChallengeContent from '../components/ChallengeContent.jsx';
import { LANGUAGE_LABELS } from '../constants.js';

/** Why there is nothing to show, when that isn't a failure to retry. */
const MISSING = {
  NOT_FOUND: ['Challenge not found', 'Check the address, or pick one from the list.'],
  VALIDATION_ERROR: ['Challenge not found', 'Check the address, or pick one from the list.'],
  GONE: ['This challenge has been archived', "It's no longer open. Pick another from the list."],
};

function Challenge({ slug }) {
  const load = useCallback((options) => challengesApi.get(slug, options), [slug]);
  const { data: challenge, error, loading, reload } = useResource(load);

  const missing = MISSING[error?.code];
  if (missing) {
    return (
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{missing[0]}</h1>
        <p className="text-sm text-muted">{missing[1]}</p>
      </div>
    );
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
      <header className="space-y-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight break-words">{challenge.title}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <DifficultyBadge difficulty={challenge.difficulty} />
            <span className="text-xs text-muted">
              {challenge.skills.map((s) => s.name).join(' · ')}
            </span>
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Detail label="Time limit">{challenge.limits.timeLimitMs} ms per test</Detail>
          <Detail label="Memory limit">{challenge.limits.memoryLimitMb} MB</Detail>
          <Detail label="Languages">
            {challenge.languages.map((l) => LANGUAGE_LABELS[l] ?? l).join(', ')}
          </Detail>
        </dl>
      </header>
      {error && (
        <Alert tone="warning" title="Showing the last loaded version">
          {errorMessage(error)}
        </Alert>
      )}
      <ChallengeContent challenge={challenge} examples={challenge.examples} />
    </article>
  );
}

/** /challenges/:slug */
export default function ChallengePage() {
  const { slug } = useParams();
  const { state } = useLocation();
  const { user } = useAuth();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        to={`/challenges${state?.search ? `?${state.search}` : ''}`}
        className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" /> All challenges
      </Link>
      <Challenge key={`${user.id}:${slug}`} slug={slug} />
    </div>
  );
}
