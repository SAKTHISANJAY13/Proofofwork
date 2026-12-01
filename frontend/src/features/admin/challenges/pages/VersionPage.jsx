import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import Alert from '../../../../components/Alert.jsx';
import Button from '../../../../components/Button.jsx';
import CodeBlock from '../../../../components/CodeBlock.jsx';
import Detail from '../../../../components/Detail.jsx';
import DifficultyBadge from '../../../../components/DifficultyBadge.jsx';
import ErrorState from '../../../../components/ErrorState.jsx';
import Markdown from '../../../../components/Markdown.jsx';
import Section from '../../../../components/Section.jsx';
import Spinner from '../../../../components/Spinner.jsx';
import { useResource } from '../../../../hooks/useResource.js';
import { useSubmit } from '../../../../hooks/useSubmit.js';
import { errorMessage } from '../../../../services/errors.js';
import { formatDate } from '../../../../utils/formatDate.js';
import ChallengeContent from '../../../challenges/components/ChallengeContent.jsx';
import { LANGUAGE_LABELS } from '../../../challenges/constants.js';
import { adminChallengesApi } from '../api.js';
import ValidationSection from '../components/ValidationSection.jsx';
import { VISIBILITY_LABELS } from '../labels.js';
import { formatBytes } from '../rules.js';

/** One test of a version; its data is fetched only when asked for. */
function VersionTest({ challengeId, number, test }) {
  const [show, { submitting, error }] = useSubmit(adminChallengesApi.testCase);
  const [data, setData] = useState(null);

  async function toggle() {
    if (data) return setData(null);
    const res = await show(challengeId, number, test.id);
    if (res.ok) setData(res.result);
  }

  return (
    <li className="space-y-3 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          <span className="font-medium">Test {test.order}</span>{' '}
          <span className="text-muted">
            · {VISIBILITY_LABELS[test.visibility]} · {formatBytes(test.inputBytes)} in,{' '}
            {formatBytes(test.outputBytes)} out
          </span>
        </p>
        <Button
          variant="secondary"
          className="px-3 py-1.5"
          loading={submitting}
          aria-expanded={Boolean(data)}
          aria-label={`${data ? 'Hide' : 'Show'} test ${test.order}`}
          onClick={toggle}
        >
          {data ? 'Hide' : 'Show'}
        </Button>
      </div>
      {error && <Alert tone="error">{errorMessage(error)}</Alert>}
      {data && (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <CodeBlock label={`Test ${test.order} input`}>{data.input}</CodeBlock>
            <CodeBlock label={`Test ${test.order} output`}>{data.expectedOutput}</CodeBlock>
          </div>
          {data.explanation && <Markdown>{data.explanation}</Markdown>}
        </div>
      )}
    </li>
  );
}

function Version({ id, number }) {
  const load = useCallback(
    (options) => adminChallengesApi.version(id, number, options),
    [id, number],
  );
  const { data: version, error, loading, reload } = useResource(load);

  if (error?.code === 'NOT_FOUND' || error?.code === 'VALIDATION_ERROR') {
    return <p className="text-sm text-muted">This version doesn't exist.</p>;
  }
  if (!version) {
    return loading ? (
      <Spinner label="Loading the version…" />
    ) : (
      <ErrorState title="Couldn't load the version" error={error} onRetry={reload} />
    );
  }

  return (
    <article className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight break-words">{version.title}</h1>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <span>
            Version {version.number} ·{' '}
            {version.state === 'DRAFT'
              ? 'Draft, not published'
              : `Published ${formatDate(version.publishedAt)}, can't be changed`}
          </span>
          <DifficultyBadge difficulty={version.difficulty} />
        </p>
      </header>
      <Section title="Settings">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Skills">{version.skills.map((s) => s.name).join(', ')}</Detail>
          <Detail label="Limits">
            {version.limits.timeLimitMs} ms · {version.limits.memoryLimitMb} MB
          </Detail>
          <Detail label="Languages">
            {version.languages.map((l) => LANGUAGE_LABELS[l] ?? l).join(', ')}
          </Detail>
          <Detail label="Validation">
            {version.validatedAt ? `Validated ${formatDate(version.validatedAt)}` : 'Not validated'}
          </Detail>
          {version.changeNote && <Detail label="What changed">{version.changeNote}</Detail>}
        </dl>
      </Section>
      {version.state === 'PUBLISHED' && (
        <ValidationSection challengeId={id} version={version} onRefresh={reload} />
      )}
      <ChallengeContent challenge={version} />
      <Section title="Test cases">
        {version.tests.length === 0 ? (
          <p className="text-sm text-muted">No test cases.</p>
        ) : (
          <ol className="divide-y divide-line rounded-md border border-line">
            {version.tests.map((test) => (
              <VersionTest key={test.id} challengeId={id} number={version.number} test={test} />
            ))}
          </ol>
        )}
      </Section>
      <Section title="Reference solution">
        {version.referenceSolution ? (
          <CodeBlock label="C++17">{version.referenceSolution.sourceCode}</CodeBlock>
        ) : (
          <p className="text-sm text-muted">None.</p>
        )}
      </Section>
    </article>
  );
}

/** /admin/challenges/:id/versions/:number */
export default function VersionPage() {
  const { id, number } = useParams();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        to={`/admin/challenges/${id}`}
        className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" /> Back to the challenge
      </Link>
      <Version key={`${id}:${number}`} id={id} number={number} />
    </div>
  );
}
