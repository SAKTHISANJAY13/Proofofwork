import { useCallback } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { Plus } from 'lucide-react';
import Alert from '../../../../components/Alert.jsx';
import Button from '../../../../components/Button.jsx';
import ChallengeStatusBadge from '../../../../components/ChallengeStatusBadge.jsx';
import DifficultyBadge from '../../../../components/DifficultyBadge.jsx';
import ErrorState from '../../../../components/ErrorState.jsx';
import Select from '../../../../components/Select.jsx';
import Spinner from '../../../../components/Spinner.jsx';
import { CHALLENGE_STATUS_LABELS } from '../../../../components/challengeStatus.js';
import { useResource } from '../../../../hooks/useResource.js';
import { useSubmit } from '../../../../hooks/useSubmit.js';
import { errorMessage } from '../../../../services/errors.js';
import { formatDate } from '../../../../utils/formatDate.js';
import ChallengeFilters from '../../../challenges/components/ChallengeFilters.jsx';
import { isFiltered, readFilters, toSearchParams } from '../../../challenges/filters.js';
import { adminChallengesApi } from '../api.js';
import { versionSummary } from '../labels.js';

const STATUS_OPTIONS = [
  { value: '', label: 'Any status' },
  ...Object.entries(CHALLENGE_STATUS_LABELS).map(([value, label]) => ({ value, label })),
];

function readAdminFilters(params) {
  const status = params.get('status') ?? '';
  return { ...readFilters(params), status: status in CHALLENGE_STATUS_LABELS ? status : '' };
}

function Results({ search, onClear }) {
  const load = useCallback(
    (options) => adminChallengesApi.list(readAdminFilters(new URLSearchParams(search)), options),
    [search],
  );
  const { data: results, error, loading, reload, setData } = useResource(load);
  const [loadMore, more] = useSubmit(adminChallengesApi.list);
  const filters = readAdminFilters(new URLSearchParams(search));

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
      <p className="text-sm text-muted">No challenges yet. Create the first one.</p>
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
          <li key={challenge.id}>
            <Link
              to={`/admin/challenges/${challenge.id}`}
              state={{ search }}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-4 hover:bg-elevated"
            >
              <span className="min-w-0">
                <span className="block text-sm font-medium break-words">{challenge.title}</span>
                <span className="block text-xs break-all text-muted">{challenge.slug}</span>
                <span className="block text-xs text-muted">
                  {versionSummary(challenge)} · Updated {formatDate(challenge.updatedAt)}
                </span>
              </span>
              <span className="flex items-center gap-3">
                <DifficultyBadge difficulty={challenge.difficulty} />
                <ChallengeStatusBadge status={challenge.status} />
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

/** /admin/challenges: every challenge, in any status. Filters live in the address. */
export default function ChallengesPage() {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const filters = readAdminFilters(params);
  const search = toSearchParams(filters).toString();
  const apply = (changes) =>
    setParams(toSearchParams({ ...filters, ...changes }), { replace: true });

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Manage challenges</h1>
          <p className="mt-1 text-sm text-muted">Newest first.</p>
        </div>
        <Link
          to="/admin/challenges/new"
          className="inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-sm font-medium text-canvas hover:brightness-110"
        >
          <Plus className="size-4" aria-hidden="true" /> New challenge
        </Link>
      </header>
      {state?.deleted && <Alert tone="success">{state.deleted} was deleted.</Alert>}
      <ChallengeFilters filters={filters} onChange={apply}>
        <Select
          id="challenge-status"
          label="Status"
          className="basis-40"
          options={STATUS_OPTIONS}
          value={filters.status}
          onChange={(event) => apply({ status: event.target.value })}
        />
      </ChallengeFilters>
      <Results key={search} search={search} onClear={() => setParams({}, { replace: true })} />
    </div>
  );
}
