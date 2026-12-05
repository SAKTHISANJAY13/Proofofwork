import { useCallback, useState } from 'react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import DifficultyBadge from '../../../components/DifficultyBadge.jsx';
import EvidenceStatusBadge from '../../../components/EvidenceStatusBadge.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDate, formatDateTime } from '../../../utils/formatDate.js';
import RequirementList from '../../evidence/components/RequirementList.jsx';
import { candidatesApi } from '../api.js';
import CandidateError from '../CandidateError.jsx';

export function PassedChallenges({ studentId, slug }) {
  const load = useCallback(
    (options) => candidatesApi.skill(studentId, slug, {}, options),
    [studentId, slug],
  );
  const { data, error, loading, reload, setData } = useResource(load);
  const [loadMore, more] = useSubmit(candidatesApi.skill);

  async function onMore() {
    const res = await loadMore(studentId, slug, { cursor: data.nextCursor });
    if (!res.ok) return;
    setData((current) => ({
      ...current,
      challenges: [...current.challenges, ...res.result.challenges],
      nextCursor: res.result.nextCursor,
    }));
  }

  if (!data) {
    return loading ? (
      <Spinner label="Loading passed challenges…" />
    ) : (
      <CandidateError title="Couldn't load the challenges" error={error} onRetry={reload} />
    );
  }
  if (data.challenges.length === 0) {
    return <p className="text-xs text-muted">No challenges passed.</p>;
  }
  return (
    <div className="space-y-2">
      <ul aria-label="Passed challenges" className="divide-y divide-line">
        {data.challenges.map((c, index) => (
          <li key={index} className="py-2">
            <p className="text-sm break-words">{c.title}</p>
            <p className="flex flex-wrap gap-x-3 text-xs text-muted">
              <DifficultyBadge difficulty={c.difficulty} />
              <span>Version {c.versionNumber}</span>
              <span>{formatDateTime(c.passedAt)}</span>
            </p>
          </li>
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

/** One skill on a candidate's page: where it stands, and what that rests on. */
export default function CandidateSkill({ studentId, skill }) {
  const [open, setOpen] = useState(false);
  const { evidence, requirements } = skill;
  return (
    <li className="space-y-1 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium break-words">{skill.name}</p>
        <EvidenceStatusBadge status={skill.status} />
      </div>
      <p className="text-xs text-muted">
        {skill.claimed ? 'Claimed by the student' : 'Not claimed by the student'}
        {evidence
          ? ` · ${evidence.passed} of ${evidence.assessed} assessed challenges passed (Easy ${evidence.passedByDifficulty.EASY}, Medium ${evidence.passedByDifficulty.MEDIUM}, Hard ${evidence.passedByDifficulty.HARD})`
          : ' · Not assessed'}
        {evidence?.lastAssessedAt && ` · Last assessed ${formatDate(evidence.lastAssessedAt)}`}
      </p>
      {evidence?.stale && (
        <p className="text-xs text-warning">Latest assessment over a year old.</p>
      )}
      {requirements.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-accent">
            What Demonstrated requires
          </summary>
          <div className="mt-2">
            <RequirementList requirements={requirements} />
          </div>
        </details>
      )}
      {evidence?.passed > 0 && (
        <>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="block text-left text-xs text-accent hover:underline pointer-coarse:min-h-11"
          >
            {open ? 'Hide' : 'Show'} passed challenges for {skill.name}
          </button>
          {open && <PassedChallenges studentId={studentId} slug={skill.slug} />}
        </>
      )}
    </li>
  );
}
