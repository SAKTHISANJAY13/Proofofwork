import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import DifficultyBadge from '../../../components/DifficultyBadge.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { useAuth } from '../../auth/useAuth.js';
import { challengesApi } from '../api.js';
import ChallengeFilters from '../components/ChallengeFilters.jsx';
import { isFiltered, readFilters, toSearchParams } from '../filters.js';

function Results({ filters, search, onClear }) {
  const key = toSearchParams(filters).toString();
  const load = useCallback(
    (options) => challengesApi.list(readFilters(new URLSearchParams(key)), options),
    [key],
  );
  const { data: results, error, loading, reload, setData } = useResource(load);
  const [loadMore, more] = useSubmit(challengesApi.list);

  async function onMore() {
    const res = await loadMore({ ...filters, cursor: results.nextCursor });
    if (!res.ok) return;
    setData((current) => ({
      items: [...current.items, ...res.result.items],
      nextCursor: res.result.nextCursor,
    }));
  }

  if (!results) {
    return loading ? (
      <Spinner label="Loading challenges…" />
    ) : (
      <ErrorState title="Couldn't load challenges" error={error} onRetry={reload} />
    );
  }
  if (results.items.length === 0) {
    return isFiltered(filters) ? (
      <div className="space-y-3">
        <p className="text-sm text-muted">No challenges match these filters.</p>
        <Button variant="secondary" onClick={onClear}>
          Clear filters
        </Button>
      </div>
    ) : (
      <p className="text-sm text-muted">No challenges have been published yet.</p>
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
        aria-label="Challenges"
        className="divide-y divide-line rounded-lg border border-line bg-surface"
      >
        {results.items.map((challenge) => (
          <li key={challenge.slug}>
            <Link
              to={`/challenges/${challenge.slug}`}
              state={{ search }}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 py-4 hover:bg-elevated"
            >
              <span className="min-w-0">
                <span className="block text-sm font-medium break-words">{challenge.title}</span>
                <span className="block text-xs text-muted">
                  {challenge.skills.map((s) => s.name).join(' · ')}
                </span>
              </span>
              <DifficultyBadge difficulty={challenge.difficulty} />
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

function Explorer() {
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
  const apply = (changes) =>
    setParams(toSearchParams({ ...filters, ...changes }), { replace: true });

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Challenges</h1>
        <p className="mt-1 text-sm text-muted">
          Programming problems, newest first. Evaluation of solutions comes in a later release.
        </p>
      </header>
      <ChallengeFilters filters={filters} onChange={apply} />
      <Results
        key={toSearchParams(filters).toString()}
        filters={filters}
        search={params.toString()}
        onClear={() => setParams({}, { replace: true })}
      />
    </div>
  );
}

/** /challenges: the explorer. Filters live in the address. */
export default function ChallengeListPage() {
  const { user } = useAuth();
  return <Explorer key={user.id} />;
}
