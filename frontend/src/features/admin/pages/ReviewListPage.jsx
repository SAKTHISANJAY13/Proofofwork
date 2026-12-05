import { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import OrgStatusBadge from '../../../components/OrgStatusBadge.jsx';
import { ORG_STATUS_LABELS } from '../../../components/orgStatus.js';
import Select from '../../../components/Select.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDate } from '../../../utils/formatDate.js';
import { ORG_LIMITS } from '../../organizations/validation.js';
import { reviewApi } from '../api.js';
import SearchForm from '../components/SearchForm.jsx';

const STATUS_OPTIONS = Object.entries(ORG_STATUS_LABELS).map(([value, label]) => ({
  value,
  label,
}));

const EMPTY_TEXT = {
  PENDING: 'No organizations are waiting for review.',
  ACTIVE: 'No approved organizations.',
  REJECTED: 'No organizations are waiting for changes.',
  SUSPENDED: 'No suspended organizations.',
};

function Queue({ status, q }) {
  const load = useCallback((options) => reviewApi.list({ status, q }, options), [status, q]);
  const { data: queue, error, loading, reload, setData } = useResource(load);
  const [loadMore, more] = useSubmit(reviewApi.list);

  async function onMore() {
    const res = await loadMore({ status, q, cursor: queue.nextCursor });
    if (!res.ok) return;
    setData((current) => ({
      items: [...current.items, ...res.result.items],
      nextCursor: res.result.nextCursor,
    }));
  }

  if (!queue) {
    return loading ? (
      <Spinner label="Loading organizations…" />
    ) : (
      <ErrorState title="Couldn't load organizations" error={error} onRetry={reload} />
    );
  }
  if (queue.items.length === 0) {
    return (
      <p className="text-sm text-muted">
        {q ? 'No organizations with that name have this status.' : EMPTY_TEXT[status]}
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
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {queue.items.map((org) => (
          <li key={org.id}>
            <Link
              to={`/admin/organizations/${org.id}`}
              state={{ status }}
              className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 hover:bg-elevated"
            >
              <span className="min-w-0">
                <span className="block text-sm font-medium break-words">{org.name}</span>
                <span className="block text-xs break-all text-muted">
                  {org.website ?? 'No website'}
                </span>
              </span>
              <span className="flex flex-col items-end gap-1">
                <OrgStatusBadge status={org.status} />
                <span className="text-xs text-muted">Submitted {formatDate(org.submittedAt)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {more.error && <Alert tone="error">{errorMessage(more.error)}</Alert>}
      {queue.nextCursor && (
        <Button variant="secondary" loading={more.submitting} onClick={onMore}>
          Load more
        </Button>
      )}
    </div>
  );
}

/** /admin/organizations: the review queue. The chosen status is kept in the URL. */
export default function ReviewListPage() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('status');
  const status = requested && requested in ORG_STATUS_LABELS ? requested : 'PENDING';
  const [q, setQ] = useState('');

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Organization review</h1>
        <p className="mt-1 text-sm text-muted">Oldest submissions come first.</p>
      </header>
      <SearchForm
        id="review-search"
        label="Organization name"
        maxLength={ORG_LIMITS.NAME_MAX}
        onSearch={setQ}
      />
      <Select
        id="review-status"
        label="Status"
        className="max-w-xs"
        options={STATUS_OPTIONS}
        value={status}
        onChange={(event) => setParams({ status: event.target.value }, { replace: true })}
      />
      <Queue key={`${status}|${q}`} status={status} q={q} />
    </div>
  );
}
