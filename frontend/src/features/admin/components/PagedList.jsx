import { useCallback } from 'react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';

/**
 * A cursor-paged list with its loading, empty, failed and "load more" states. Give it
 * a `key` that changes with the filters, so a new search starts clean.
 *
 * @param {object} props
 * @param {(params: object, options?: object) => Promise<{items: object[], nextCursor: ?string}>}
 *   props.list a module function
 * @param {object} props.params the filters
 */
export default function PagedList({ list, params, label, empty, children }) {
  // The parameters are fixed for this instance (see `key`).
  const query = JSON.stringify(params);
  const load = useCallback((options) => list(JSON.parse(query), options), [list, query]);
  const { data: page, error, loading, reload, setData } = useResource(load);
  const [loadMore, more] = useSubmit(list);

  async function onMore() {
    const res = await loadMore({ ...params, cursor: page.nextCursor });
    if (!res.ok) return;
    setData((current) => ({
      items: [...current.items, ...res.result.items],
      nextCursor: res.result.nextCursor,
    }));
  }

  if (!page) {
    return loading ? (
      <Skeleton label={`Loading ${label}…`} lines={5} />
    ) : (
      <ErrorState title={`Couldn't load ${label}`} error={error} onRetry={reload} />
    );
  }
  if (page.items.length === 0) return <p className="text-sm text-muted">{empty}</p>;

  return (
    <div className="space-y-4">
      {error && (
        <Alert tone="warning" title="Showing the last loaded list">
          {errorMessage(error)}
        </Alert>
      )}
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface px-5 shadow-card">
        {page.items.map(children)}
      </ul>
      {more.error && <Alert tone="error">{errorMessage(more.error)}</Alert>}
      {page.nextCursor && (
        <Button variant="secondary" loading={more.submitting} onClick={onMore}>
          Load more
        </Button>
      )}
    </div>
  );
}
