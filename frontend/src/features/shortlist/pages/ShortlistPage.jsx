import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import { buttonClass, CARD, EMPTY } from '../../../components/styles.js';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import CandidateError from '../../candidates/CandidateError.jsx';
import { useOrganization } from '../../organizations/useOrganization.js';
import { shortlistApi } from '../api.js';
import SavedCard from '../components/SavedCard.jsx';
import { COMPARE_MAX, COMPARE_MIN } from '../limits.js';
import { removalQuestion } from '../removalQuestion.js';
import { readSelection, toSelection } from '../selection.js';
import { useDrafts } from '../useDrafts.js';

function List({ orgId }) {
  const [params, setParams] = useSearchParams();
  const selected = readSelection(params);
  const load = useCallback((options) => shortlistApi.list(orgId, {}, options), [orgId]);
  const { data, error, loading, reload, setData } = useResource(load);
  const [loadMore, more] = useSubmit(shortlistApi.list);
  const [removeEntry, removing] = useSubmit(shortlistApi.remove);
  const drafts = useDrafts();

  const select = (ids) => setParams(toSelection(ids), { replace: true });

  async function onMore() {
    const res = await loadMore(orgId, { cursor: data.nextCursor });
    if (!res.ok) return;
    setData((current) => {
      const seen = new Set(current.items.map((e) => e.studentId));
      return {
        items: [...current.items, ...res.result.items.filter((e) => !seen.has(e.studentId))],
        nextCursor: res.result.nextCursor,
      };
    });
  }

  async function onRemove(entry) {
    const name = entry.fullName ?? 'this candidate';
    if (!window.confirm(removalQuestion(name, drafts(entry.studentId).dirty))) return;
    const res = await removeEntry(orgId, entry.studentId);
    if (!res.ok) return;
    if (selected.includes(entry.studentId)) {
      select(selected.filter((id) => id !== entry.studentId));
    }
    setData((current) => ({
      ...current,
      items: current.items.filter((e) => e.studentId !== entry.studentId),
    }));
  }

  if (!data) {
    return loading ? (
      <Skeleton label="Loading your shortlist…" lines={6} />
    ) : (
      <CandidateError title="Couldn't load the shortlist" error={error} onRetry={reload} />
    );
  }
  if (data.items.length === 0 && !data.nextCursor) {
    return (
      <p className={EMPTY}>
        Nobody is on the shortlist yet.{' '}
        <Link to="/employer/candidates" className="text-accent hover:underline">
          Find candidates
        </Link>
      </p>
    );
  }

  const query = toSelection(selected).toString();
  const from = `/employer/shortlist${query ? `?${query}` : ''}`;
  return (
    <div className="space-y-4">
      <div className={`${CARD} flex flex-wrap items-center gap-3 px-4 py-3 text-sm`}>
        <p className="text-muted" role="status">
          {selected.length} of {COMPARE_MAX} chosen to compare
        </p>
        {selected.length >= COMPARE_MIN ? (
          <Link to={`/employer/shortlist/compare?${query}`} className={buttonClass('primary')}>
            Compare candidates
          </Link>
        ) : (
          <span className="text-muted">Choose at least {COMPARE_MIN}.</span>
        )}
        {selected.length > 0 && (
          <Button variant="ghost" onClick={() => select([])}>
            Clear selection
          </Button>
        )}
      </div>
      {error && (
        <Alert tone="warning" title="Showing the last loaded shortlist">
          {errorMessage(error)}
        </Alert>
      )}
      {removing.error && <Alert tone="error">{errorMessage(removing.error)}</Alert>}
      <ul aria-label="Shortlisted candidates" className="space-y-3">
        {data.items.map((entry) => (
          <SavedCard
            key={entry.studentId}
            entry={entry}
            from={from}
            selected={selected.includes(entry.studentId)}
            selectable={selected.length < COMPARE_MAX}
            onSelect={(on) =>
              select(
                on
                  ? [...selected, entry.studentId]
                  : selected.filter((id) => id !== entry.studentId),
              )
            }
            onRemove={() => onRemove(entry)}
            notes={drafts(entry.studentId)}
          />
        ))}
      </ul>
      {more.error && <Alert tone="error">{errorMessage(more.error)}</Alert>}
      {data.nextCursor && (
        <Button variant="secondary" loading={more.submitting} onClick={onMore}>
          Load more
        </Button>
      )}
    </div>
  );
}

/** /employer/shortlist: the organization's saved candidates. */
export default function ShortlistPage() {
  const { membership } = useOrganization();
  return (
    <>
      <header>
        <h2 className="text-lg font-semibold">Shortlist</h2>
        <p className="mt-1 text-sm text-muted">
          Shared by everyone in your organization. Candidates aren’t told they were saved.
        </p>
      </header>
      <List key={membership.organization.id} orgId={membership.organization.id} />
    </>
  );
}
