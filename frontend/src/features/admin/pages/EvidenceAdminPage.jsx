import { useState } from 'react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Detail from '../../../components/Detail.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Section from '../../../components/Section.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDateTime } from '../../../utils/formatDate.js';
import { useAuth } from '../../auth/useAuth.js';
import { evidenceAdminApi } from '../evidenceApi.js';

function Overview() {
  const { data, error, loading, reload } = useResource(evidenceAdminApi.overview);
  const [recalculate, { submitting, error: failed }] = useSubmit(evidenceAdminApi.recalculate);
  const [marked, setMarked] = useState(null);

  async function onRecalculate() {
    if (
      !window.confirm(
        'Recalculate evidence for every student with results? Statuses are worked out again from stored results.',
      )
    ) {
      return;
    }
    setMarked(null);
    const res = await recalculate();
    if (res.ok) {
      setMarked(res.result.marked);
      reload();
    }
  }

  if (!data) {
    return loading ? (
      <Spinner label="Loading evidence status…" />
    ) : (
      <ErrorState title="Couldn't load evidence status" error={error} onRetry={reload} />
    );
  }
  const { students } = data;
  return (
    <>
      {error && (
        <Alert tone="warning" title="Showing the last loaded status">
          {errorMessage(error)}
        </Alert>
      )}
      <Section
        title="Calculation"
        description={`Rules ${data.rulesVersion}. The worker updates evidence as results arrive.`}
        actions={
          <Button variant="secondary" loading={loading} onClick={reload}>
            Refresh
          </Button>
        }
      >
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Students with results">{students.total}</Detail>
          <Detail label="Waiting to be calculated">{students.pending}</Detail>
          <Detail label="Failing, being retried">{students.failing}</Detail>
          <Detail label="On older rules">{students.outdatedRules}</Detail>
          <Detail label="Waiting since" empty="Nothing is waiting">
            {data.oldestPendingAt && formatDateTime(data.oldestPendingAt)}
          </Detail>
        </dl>
        <div className="mt-5 space-y-3">
          {failed && <Alert tone="error">{errorMessage(failed)}</Alert>}
          {marked !== null && (
            <Alert tone="success">
              {marked} {marked === 1 ? 'student' : 'students'} marked for recalculation.
            </Alert>
          )}
          <Button variant="secondary" loading={submitting} onClick={onRecalculate}>
            Recalculate all
          </Button>
        </div>
      </Section>
      <Section
        title="Available challenges"
        description={`A skill needs ${data.requiredAvailable} published, validated challenges before anyone can show Demonstrated.`}
      >
        <ul className="divide-y divide-line text-sm">
          {data.availability.map((skill) => (
            <li key={skill.slug} className="flex flex-wrap justify-between gap-2 py-2">
              <span>{skill.name}</span>
              <span
                className={skill.available < data.requiredAvailable ? 'text-warning' : 'text-muted'}
              >
                {skill.available} available
                {skill.available < data.requiredAvailable && ' (too few)'}
              </span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

/** /admin/evidence */
export default function EvidenceAdminPage() {
  const { user } = useAuth();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">Skill evidence</h1>
      <Overview key={user.id} />
    </div>
  );
}
