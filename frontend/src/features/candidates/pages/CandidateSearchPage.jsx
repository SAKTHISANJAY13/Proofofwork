import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import EvidenceStatusBadge from '../../../components/EvidenceStatusBadge.jsx';
import Section from '../../../components/Section.jsx';
import Select from '../../../components/Select.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { skillsApi } from '../../skills/api.js';
import { candidatesApi } from '../api.js';
import CandidateError from '../CandidateError.jsx';
import { MAX_SKILLS, STATUS_OPTIONS, readSearch, toSearch } from '../filters.js';

const loadSkills = (options) => skillsApi.search({}, options);

function Filters({ search, onChange }) {
  const { data, error, reload } = useResource(loadSkills);
  const toggle = (slug, on) =>
    onChange({
      ...search,
      skills: on ? [...search.skills, slug] : search.skills.filter((s) => s !== slug),
    });

  return (
    <Section title="What to look for" description={`Choose 1 to ${MAX_SKILLS} skills.`}>
      {!data && !error && <Spinner label="Loading skills…" />}
      {!data && error && <ErrorState title="Couldn't load skills" error={error} onRetry={reload} />}
      {data && (
        <div className="space-y-4">
          <fieldset>
            <legend className="text-sm font-medium">Skills</legend>
            <div className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-2">
              {data
                .filter((s) => s.assessable)
                .map((skill) => {
                  const checked = search.skills.includes(skill.slug);
                  return (
                    <label key={skill.slug} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 accent-accent"
                        checked={checked}
                        disabled={!checked && search.skills.length >= MAX_SKILLS}
                        onChange={(e) => toggle(skill.slug, e.target.checked)}
                      />
                      {skill.name}
                    </label>
                  );
                })}
            </div>
          </fieldset>
          <Select
            id="status"
            label="Minimum status, for every chosen skill"
            options={STATUS_OPTIONS}
            value={search.status}
            onChange={(e) => onChange({ ...search, status: e.target.value })}
          />
        </div>
      )}
    </Section>
  );
}

function Results({ search }) {
  const key = toSearch(search).toString();
  const load = useCallback(
    (options) => candidatesApi.search(readSearch(new URLSearchParams(key)), options),
    [key],
  );
  const { data: results, error, loading, reload, setData } = useResource(load);
  const [loadMore, more] = useSubmit(candidatesApi.search);

  async function onMore() {
    const res = await loadMore({ ...search, cursor: results.nextCursor });
    if (!res.ok) return;
    setData((current) => ({
      items: [...current.items, ...res.result.items],
      nextCursor: res.result.nextCursor,
    }));
  }

  if (!results) {
    return loading ? (
      <Spinner label="Searching…" />
    ) : (
      <CandidateError title="Couldn't search candidates" error={error} onRetry={reload} />
    );
  }
  if (results.items.length === 0) {
    return (
      <p className="text-sm text-muted">
        No discoverable students match. Try fewer skills or a lower minimum status.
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
      <ul
        aria-label="Candidates"
        className="divide-y divide-line rounded-lg border border-line bg-surface"
      >
        {results.items.map((candidate) => (
          <li key={candidate.studentId} className="px-5 py-4">
            <Link
              to={`/employer/candidates/${candidate.studentId}`}
              className="text-sm font-medium break-words text-accent hover:underline"
            >
              {candidate.fullName}
            </Link>
            {candidate.headline && <p className="text-sm break-words">{candidate.headline}</p>}
            <p className="text-xs text-muted">
              {[candidate.institution, candidate.graduationYear].filter(Boolean).join(' · ')}
            </p>
            <ul className="mt-2 space-y-1">
              {candidate.matchedSkills.map((skill) => (
                <li key={skill.slug} className="flex flex-wrap items-center gap-x-3 text-xs">
                  <span className="font-medium">{skill.name}</span>
                  <EvidenceStatusBadge status={skill.status} />
                  <span className="text-muted">{skill.uniquePassed} passed</span>
                </li>
              ))}
            </ul>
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

/** /employer/candidates: find discoverable students by evidence. */
export default function CandidateSearchPage() {
  const [params, setParams] = useSearchParams();
  const search = readSearch(params);
  return (
    <>
      <Filters search={search} onChange={(next) => setParams(toSearch(next), { replace: true })} />
      {search.skills.length === 0 ? (
        <p className="text-sm text-muted">Choose a skill to see candidates.</p>
      ) : (
        <Results key={toSearch(search).toString()} search={search} />
      )}
    </>
  );
}
