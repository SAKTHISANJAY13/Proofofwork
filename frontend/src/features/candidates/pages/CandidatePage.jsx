import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Detail from '../../../components/Detail.jsx';
import DifficultyBadge from '../../../components/DifficultyBadge.jsx';
import EvidenceStatusBadge from '../../../components/EvidenceStatusBadge.jsx';
import ExternalLink from '../../../components/ExternalLink.jsx';
import Section from '../../../components/Section.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDateTime } from '../../../utils/formatDate.js';
import { candidatesApi } from '../api.js';
import CandidateError from '../CandidateError.jsx';

const LINKS = [
  ['github', 'GitHub'],
  ['linkedin', 'LinkedIn'],
  ['portfolio', 'Portfolio'],
];

function PassedChallenges({ studentId, slug }) {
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

function Skill({ studentId, skill }) {
  const [open, setOpen] = useState(false);
  const { evidence } = skill;
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium break-words">{skill.name}</p>
        <EvidenceStatusBadge status={skill.status} />
      </div>
      <p className="mt-1 text-xs text-muted">
        {skill.claimed ? 'Claimed by the student' : 'Not claimed by the student'}
        {evidence
          ? ` · ${evidence.passed} of ${evidence.assessed} assessed challenges passed (Easy ${evidence.passedByDifficulty.EASY}, Medium ${evidence.passedByDifficulty.MEDIUM}, Hard ${evidence.passedByDifficulty.HARD})`
          : ' · Not assessed'}
        {evidence?.stale && ' · Latest assessment over a year old'}
      </p>
      {evidence?.passed > 0 && (
        <>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="mt-1 text-xs text-accent hover:underline"
          >
            {open ? 'Hide' : 'Show'} passed challenges for {skill.name}
          </button>
          {open && <PassedChallenges studentId={studentId} slug={skill.slug} />}
        </>
      )}
    </li>
  );
}

function Candidate({ studentId }) {
  const load = useCallback((options) => candidatesApi.get(studentId, options), [studentId]);
  const { data, error, loading, reload } = useResource(load);

  if (!data) {
    return loading ? (
      <Spinner label="Loading candidate…" />
    ) : (
      <CandidateError title="Couldn't load this candidate" error={error} onRetry={reload} />
    );
  }
  const education = data.education;
  return (
    <>
      <Section title={data.fullName} description={data.headline ?? undefined}>
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Location">{data.location}</Detail>
          <Detail label="Education">
            {education &&
              [
                education.institution,
                education.degree,
                education.fieldOfStudy,
                education.graduationYear,
              ]
                .filter(Boolean)
                .join(', ')}
          </Detail>
          {LINKS.map(([key, label]) => (
            <Detail key={key} label={label}>
              {data.links[key] && <ExternalLink href={data.links[key]} />}
            </Detail>
          ))}
        </dl>
        {data.bio && (
          <p className="mt-4 text-sm whitespace-pre-line break-words text-muted">{data.bio}</p>
        )}
      </Section>
      <Section title="Skills" description={data.disclaimer}>
        {data.skills.length === 0 ? (
          <p className="text-sm text-muted">No skills listed.</p>
        ) : (
          <ul className="divide-y divide-line">
            {data.skills.map((skill) => (
              <Skill key={skill.slug} studentId={studentId} skill={skill} />
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

/** /employer/candidates/:studentId */
export default function CandidatePage() {
  const { studentId } = useParams();
  return (
    <>
      <Link to="/employer/candidates" className="inline-block text-sm text-accent hover:underline">
        Back to search
      </Link>
      <Candidate key={studentId} studentId={studentId} />
    </>
  );
}
