import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router';
import Button from '../../../components/Button.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { errorMessage } from '../../../services/errors.js';
import { candidatesApi } from '../../candidates/api.js';
import CandidateError from '../../candidates/CandidateError.jsx';
import ComparisonTable from '../components/ComparisonTable.jsx';
import { COMPARE_MIN } from '../limits.js';
import { readSelection, toSelection } from '../selection.js';

const GONE = ['NOT_FOUND', 'VALIDATION_ERROR'];

function Comparison({ query, onRemove }) {
  // One request per candidate, with the same checks as viewing them; one that fails
  // doesn't hide the others.
  const load = useCallback(
    async (options) => {
      const ids = readSelection(new URLSearchParams(query));
      const results = await Promise.allSettled(ids.map((id) => candidatesApi.get(id, options)));
      return results.map((result, i) => ({
        id: ids[i],
        data: result.value ?? null,
        error: result.reason ?? null,
      }));
    },
    [query],
  );
  const { data: columns, loading, reload } = useResource(load);

  if (!columns) return loading ? <Skeleton label="Loading candidates…" lines={8} /> : null;
  // Something that concerns the whole page, such as the organization not being approved.
  const blocked = columns.find((c) =>
    ['ORG_NOT_ACTIVE', 'EMAIL_NOT_VERIFIED'].includes(c.error?.code),
  );
  if (blocked) return <CandidateError error={blocked.error} />;

  const described = columns.map((c) => {
    if (c.data?.saved) return { ...c, problem: null };
    let problem = errorMessage(c.error);
    if (c.data) problem = 'Not on your shortlist';
    else if (GONE.includes(c.error?.code)) problem = 'No longer available';
    return { ...c, data: null, problem };
  });
  const failed = columns.some((c) => c.error && !GONE.includes(c.error.code));
  return (
    <div className="space-y-3">
      {failed && (
        <Button variant="secondary" onClick={reload}>
          Try again
        </Button>
      )}
      <ComparisonTable
        columns={described}
        onRemove={onRemove}
        back={`/employer/shortlist/compare?${query}`}
      />
    </div>
  );
}

/** /employer/shortlist/compare?c=…: two to four shortlisted candidates side by side. */
export default function ComparePage() {
  const [params, setParams] = useSearchParams();
  const ids = readSelection(params);
  const query = toSelection(ids).toString();
  return (
    <>
      <Link
        to={`/employer/shortlist${query ? `?${query}` : ''}`}
        className="inline-block text-sm text-accent hover:underline"
      >
        Back to shortlist
      </Link>
      <header>
        <h2 className="text-lg font-semibold">Compare candidates</h2>
        <p className="mt-1 text-sm text-muted">
          Evidence side by side, in the order you chose. There is no score or ranking: more passed
          challenges doesn’t make someone the better candidate, and missing evidence isn’t a
          failure.
        </p>
      </header>
      {ids.length < COMPARE_MIN ? (
        <p className="text-sm text-muted">
          Choose at least {COMPARE_MIN} candidates on the shortlist.
        </p>
      ) : (
        <Comparison
          key={query}
          query={query}
          onRemove={(id) =>
            setParams(toSelection(ids.filter((other) => other !== id)), { replace: true })
          }
        />
      )}
    </>
  );
}
