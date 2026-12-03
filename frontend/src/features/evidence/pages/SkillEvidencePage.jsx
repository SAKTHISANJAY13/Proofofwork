import { useCallback } from 'react';
import { Link, useParams } from 'react-router';
import { CircleCheck, CircleDashed } from 'lucide-react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import DifficultyBadge from '../../../components/DifficultyBadge.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import EvidenceStatusBadge from '../../../components/EvidenceStatusBadge.jsx';
import Section from '../../../components/Section.jsx';
import Spinner from '../../../components/Spinner.jsx';
import VerdictBadge from '../../../components/VerdictBadge.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDateTime } from '../../../utils/formatDate.js';
import { useAuth } from '../../auth/useAuth.js';
import { SLUG_PATTERN } from '../../challenges/constants.js';
import { evidenceApi } from '../api.js';
import CalculationNotice from '../components/CalculationNotice.jsx';
import { requirementLabel, standingSentence } from '../sentences.js';

function Requirements({ requirements }) {
  return (
    <Section title="What Demonstrated requires">
      <ul className="space-y-2 text-sm">
        {requirements.map((r) => {
          const Icon = r.met ? CircleCheck : CircleDashed;
          return (
            <li key={r.key} className="flex gap-2">
              <Icon
                className={`mt-0.5 size-4 shrink-0 ${r.met ? 'text-success' : 'text-muted'}`}
                aria-hidden="true"
              />
              <span>
                {requirementLabel(r)}
                <span className="block text-xs text-muted">
                  {r.met ? 'Met' : 'Not met'}: {r.actual} of {r.required}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function Contribution({ item }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium break-words">
          {item.challenge.open ? (
            <Link to={`/challenges/${item.challenge.slug}`} className="hover:underline">
              {item.challenge.title}
            </Link>
          ) : (
            item.challenge.title
          )}
        </p>
        <p className="flex flex-wrap items-baseline gap-x-3 text-xs text-muted">
          <DifficultyBadge difficulty={item.difficulty} />
          <span>Version {item.versionNumber}</span>
          <span>{formatDateTime(item.submittedAt)}</span>
          <span>
            {item.attempts} {item.attempts === 1 ? 'attempt' : 'attempts'}
          </span>
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
        <VerdictBadge verdict={item.verdict} />
        <span className="text-xs text-muted">
          {item.passed ? 'Counts as passed' : 'Counts as attempted'}
        </span>
        <Link
          to={`/submissions/${item.submissionId}`}
          className="text-xs text-accent hover:underline"
          aria-label={`Open your submission for ${item.challenge.title}`}
        >
          Open submission
        </Link>
      </div>
    </li>
  );
}

function Detail({ slug }) {
  const load = useCallback((options) => evidenceApi.skill(slug, {}, options), [slug]);
  const { data, error, loading, reload, setData } = useResource(load);
  const [loadMore, more] = useSubmit(evidenceApi.skill);

  async function onMore() {
    const res = await loadMore(slug, { cursor: data.nextCursor });
    if (!res.ok) return;
    setData((current) => ({
      ...current,
      contributions: [...current.contributions, ...res.result.contributions],
      nextCursor: res.result.nextCursor,
    }));
  }

  if (!data) {
    if (loading) return <Spinner label="Loading your evidence…" />;
    if (error?.code === 'NOT_FOUND') {
      return (
        <p className="text-sm text-muted">
          You have no claim or evidence for this skill.{' '}
          <Link to="/student/profile" className="text-accent hover:underline">
            Back to your profile
          </Link>
        </p>
      );
    }
    return <ErrorState title="Couldn't load this evidence" error={error} onRetry={reload} />;
  }

  const sentence = standingSentence(data);
  return (
    <>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight break-words">{data.skill.name}</h1>
        <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted">
          <EvidenceStatusBadge status={data.status} />
          {!data.claimed && <span>Not claimed</span>}
          {!data.skill.active && <span className="text-warning">Retired skill</span>}
          {!data.skill.assessable && <span>Not yet assessable</span>}
        </p>
        {sentence && <p className="text-sm">{sentence}</p>}
        {data.evidence?.stale && (
          <p className="text-sm text-warning">The latest assessment is over a year old.</p>
        )}
        <p className="text-sm text-muted">{data.disclaimer}</p>
      </header>

      {error && (
        <Alert tone="warning" title="Showing the last loaded evidence">
          {errorMessage(error)}
        </Alert>
      )}
      <CalculationNotice calculation={data.calculation} onRefresh={reload} />
      {data.requirements.length > 0 && <Requirements requirements={data.requirements} />}

      <Section title="Assessed challenges" description="Each challenge counts once.">
        {data.contributions.length === 0 ? (
          <p className="text-sm text-muted">
            Nothing has been assessed yet.{' '}
            <Link to="/challenges" className="text-accent hover:underline">
              Browse challenges
            </Link>
          </p>
        ) : (
          <ul aria-label="Assessed challenges" className="divide-y divide-line">
            {data.contributions.map((item) => (
              <Contribution key={item.submissionId} item={item} />
            ))}
          </ul>
        )}
        {more.error && <Alert tone="error">{errorMessage(more.error)}</Alert>}
        {data.nextCursor && (
          <Button variant="secondary" loading={more.submitting} onClick={onMore}>
            Load more
          </Button>
        )}
      </Section>
    </>
  );
}

function Page() {
  const { slug } = useParams();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link to="/student/profile" className="text-sm text-accent hover:underline">
        Back to your profile
      </Link>
      {SLUG_PATTERN.test(slug) ? (
        <Detail key={slug} slug={slug} />
      ) : (
        <p className="text-sm text-muted">You have no claim or evidence for this skill.</p>
      )}
    </div>
  );
}

/** /student/skills/:slug: the student's own evidence for one skill. */
export default function SkillEvidencePage() {
  const { user } = useAuth();
  return <Page key={user.id} />;
}
