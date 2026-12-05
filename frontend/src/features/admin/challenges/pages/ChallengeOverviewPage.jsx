import { useCallback } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import Alert from '../../../../components/Alert.jsx';
import ChallengeStatusBadge from '../../../../components/ChallengeStatusBadge.jsx';
import Detail from '../../../../components/Detail.jsx';
import DifficultyBadge from '../../../../components/DifficultyBadge.jsx';
import ErrorState from '../../../../components/ErrorState.jsx';
import Section from '../../../../components/Section.jsx';
import Spinner from '../../../../components/Spinner.jsx';
import { useResource } from '../../../../hooks/useResource.js';
import { errorMessage } from '../../../../services/errors.js';
import { formatDate } from '../../../../utils/formatDate.js';
import { adminChallengesApi } from '../api.js';
import LifecyclePanel from '../components/LifecyclePanel.jsx';
import TestList from '../components/TestList.jsx';
import ValidationSection from '../components/ValidationSection.jsx';
import { historyLabel, versionSummary } from '../labels.js';

function Overview({ id, notice, search }) {
  const navigate = useNavigate();
  const load = useCallback((options) => adminChallengesApi.get(id, options), [id]);
  const { data: challenge, error, loading, reload, setData } = useResource(load);

  if (error?.code === 'NOT_FOUND') {
    return <p className="text-sm text-muted">This challenge doesn't exist, or was deleted.</p>;
  }
  if (!challenge) {
    return loading ? (
      <Spinner label="Loading the challenge…" />
    ) : (
      <ErrorState title="Couldn't load the challenge" error={error} onRetry={reload} />
    );
  }
  const shown = challenge.draft ?? challenge.current;

  return (
    <>
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight break-words">{challenge.title}</h1>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <ChallengeStatusBadge status={challenge.status} />
          <DifficultyBadge difficulty={challenge.difficulty} />
          <span className="text-xs text-muted">{versionSummary(challenge)}</span>
        </p>
      </header>
      {notice && <Alert tone="success">{notice}</Alert>}
      {error && (
        <Alert tone="warning" title="Showing the last loaded details">
          {errorMessage(error)}
        </Alert>
      )}

      <LifecyclePanel
        challenge={challenge}
        onChanged={setData}
        onOutOfDate={reload}
        onDeleted={() =>
          navigate(`/admin/challenges${search ? `?${search}` : ''}`, {
            state: { deleted: challenge.title },
          })
        }
      />

      <Section
        title={challenge.draft ? `Draft version ${shown.number}` : `Version ${shown.number}`}
        actions={
          <Link
            to={`/admin/challenges/${id}/versions/${shown.number}`}
            className="text-sm text-accent hover:underline"
          >
            Read it all
          </Link>
        }
      >
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Title">{shown.title}</Detail>
          <Detail label="Address">
            <code className="break-all">/challenges/{challenge.slug}</code>
          </Detail>
          <Detail label="Skills">{shown.skills.map((s) => s.name).join(', ')}</Detail>
          <Detail label="Limits">
            {shown.limits.timeLimitMs} ms · {shown.limits.memoryLimitMb} MB
          </Detail>
          <Detail label="Reference solution" empty="None">
            {shown.referenceSolution &&
              (challenge.draft ? 'Stored; checked after publishing' : 'Stored')}
          </Detail>
        </dl>
      </Section>

      {challenge.current && (
        <ValidationSection
          key={challenge.current.number}
          challengeId={id}
          version={challenge.current}
          onRefresh={reload}
        />
      )}

      <TestList challenge={challenge} onChanged={setData} onOutOfDate={reload} />

      <Section title="Versions">
        <ul className="space-y-3">
          {challenge.versions.map((version) => (
            <li key={version.number} className="text-sm">
              <Link
                to={`/admin/challenges/${id}/versions/${version.number}`}
                className="font-medium text-accent hover:underline"
              >
                Version {version.number}
              </Link>{' '}
              <span className="text-muted">
                ·{' '}
                {version.state === 'DRAFT'
                  ? 'Draft'
                  : `Published ${formatDate(version.publishedAt)} · ${version.validatedAt ? 'Validated' : 'Not validated'}`}
              </span>
              {version.changeNote && (
                <p className="mt-1 break-words whitespace-pre-line text-muted">
                  {version.changeNote}
                </p>
              )}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="History">
        <ol className="space-y-2">
          {challenge.history.map((entry, index) => (
            <li key={`${entry.at}:${index}`} className="text-sm">
              <span className="font-medium">{historyLabel(entry)}</span>{' '}
              <span className="text-muted">
                {entry.version !== null && `· version ${entry.version} `}· {formatDate(entry.at)}
              </span>
            </li>
          ))}
        </ol>
      </Section>
    </>
  );
}

/** /admin/challenges/:id */
export default function ChallengeOverviewPage() {
  const { id } = useParams();
  const { state } = useLocation();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link
        to={`/admin/challenges${state?.search ? `?${state.search}` : ''}`}
        className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" /> All challenges
      </Link>
      <Overview key={id} id={id} notice={state?.notice} search={state?.search} />
    </div>
  );
}
