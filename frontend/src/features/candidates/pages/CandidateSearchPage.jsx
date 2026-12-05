import { useCallback } from 'react';
import { useSearchParams } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import { EMPTY } from '../../../components/styles.js';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { useOrganization } from '../../organizations/useOrganization.js';
import { candidatesApi } from '../api.js';
import CandidateError from '../CandidateError.jsx';
import CandidateCard from '../components/CandidateCard.jsx';
import SearchFilters from '../components/SearchFilters.jsx';
import { readSearch, toSearch } from '../filters.js';

/** Someone whose evidence changed between two pages can come back on the second. */
function append(current, next) {
  const seen = new Set(current.items.map((c) => c.studentId));
  return {
    items: [...current.items, ...next.items.filter((c) => !seen.has(c.studentId))],
    nextCursor: next.nextCursor,
  };
}

function Results({ search, onReset }) {
  const key = toSearch(search).toString();
  const load = useCallback(
    (options) => candidatesApi.search(readSearch(new URLSearchParams(key)), options),
    [key],
  );
  const { data: results, error, loading, reload, setData } = useResource(load);
  const [loadMore, more] = useSubmit(candidatesApi.search);

  async function onMore() {
    const res = await loadMore({ ...search, cursor: results.nextCursor });
    if (res.ok) setData((current) => append(current, res.result));
  }

  const setSaved = (id, saved) =>
    setData((current) => ({
      ...current,
      items: current.items.map((c) => (c.studentId === id ? { ...c, saved } : c)),
    }));

  if (!results) {
    if (loading) return <Skeleton label="Searching…" lines={6} />;
    // The server refused the search itself (say, a retired skill in an old link), so
    // sending it again can't help.
    if (error?.code === 'VALIDATION_ERROR') {
      return (
        <div className="space-y-3">
          <Alert tone="warning" title="This search can't be run">
            One of the chosen skills isn&apos;t available. Reset the filters and choose again.
          </Alert>
          <Button variant="secondary" onClick={onReset}>
            Reset filters
          </Button>
        </div>
      );
    }
    return <CandidateError title="Couldn't search candidates" error={error} onRetry={reload} />;
  }
  if (results.items.length === 0 && !results.nextCursor) {
    return (
      <p className={EMPTY}>
        No discoverable students match. Try fewer skills or a lower minimum status. Demonstrated
        also needs enough published challenges for the skill.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {error && (
        <Alert tone="warning" title="Showing the last loaded results">
          {errorMessage(error)}
        </Alert>
      )}
      <p role="status" className="text-sm text-muted">
        {results.items.length} {results.items.length === 1 ? 'candidate' : 'candidates'} shown
        {results.nextCursor && ', with more to load'}
      </p>
      <ul aria-label="Candidates" className="space-y-3">
        {results.items.map((candidate) => (
          <CandidateCard
            key={candidate.studentId}
            candidate={candidate}
            search={key}
            onSaved={(saved) => setSaved(candidate.studentId, saved)}
          />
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

/** /employer/candidates: find discoverable students by evidence. */
export default function CandidateSearchPage() {
  const [params, setParams] = useSearchParams();
  const search = readSearch(params);
  const change = (next) => setParams(toSearch(next), { replace: true });
  const reset = () => setParams({}, { replace: true });
  const { membership } = useOrganization();
  // No form for a search the server would refuse. It still decides every request.
  if (membership?.organization.status !== 'ACTIVE') {
    return <CandidateError error={{ code: 'ORG_NOT_ACTIVE' }} />;
  }
  return (
    <>
      <header>
        <h2 className="text-lg font-semibold">Find candidates</h2>
        <p className="mt-1 text-sm text-muted">
          Search students who chose to be discoverable, by what they have shown in graded,
          unproctored challenges. A skill a student only claims does not match.
        </p>
      </header>
      <div className="grid items-start gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <SearchFilters search={search} onChange={change} onReset={reset} />
        {search.skills.length === 0 ? (
          <p className={EMPTY}>Choose a skill to see candidates.</p>
        ) : (
          <section aria-label="Results" className="min-w-0">
            <Results key={toSearch(search).toString()} search={search} onReset={reset} />
          </section>
        )}
      </div>
    </>
  );
}
