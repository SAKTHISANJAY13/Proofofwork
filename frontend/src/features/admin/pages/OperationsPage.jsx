import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Detail from '../../../components/Detail.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Section from '../../../components/Section.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDateTime } from '../../../utils/formatDate.js';
import { adminApi } from '../api.js';
import { CAPABILITIES } from '../health.js';
import PageHeader from '../components/PageHeader.jsx';

const SANDBOX = {
  ready: 'Ready at the last beat',
  unavailable: 'Unavailable',
  'not-configured': 'Not configured',
};
const CAPABILITY_NAMES = { ...CAPABILITIES, evaluation: 'code evaluation' };
const REACH = { up: 'Reachable', down: 'Not reachable' };
const QUEUE_LABELS = {
  email: 'Email',
  evaluation: 'Evaluation',
  validation: 'Challenge checks',
};
const when = (value) => value && formatDateTime(value);

const Unknown = ({ what }) => <Alert tone="warning">{what} is unknown: it couldn’t be read.</Alert>;

function Workers({ workers }) {
  if (!workers) return <Unknown what="Worker status" />;
  if (workers.length === 0) {
    return <Alert tone="warning">No worker has been seen in the last 45 seconds.</Alert>;
  }
  return (
    <ul className="divide-y divide-line">
      {workers.map((worker, index) => (
        <li key={`${worker.startedAt}:${index}`} className="py-3">
          <dl className="grid gap-4 sm:grid-cols-2">
            <Detail label="Roles">{worker.roles.join(', ')}</Detail>
            <Detail label="Sandbox" empty="Not this worker’s job">
              {SANDBOX[worker.sandbox]}
            </Detail>
            {worker.capabilities && (
              <Detail label="Doing" empty="Nothing">
                {/* The worker's own words for each state; only the names are spelled out. */}
                <ul>
                  {Object.entries(worker.capabilities).map(([name, state]) => (
                    <li key={name}>
                      {CAPABILITY_NAMES[name] ?? name}: {state}
                    </li>
                  ))}
                </ul>
              </Detail>
            )}
            <Detail label="Running since">{when(worker.startedAt)}</Detail>
            <Detail label="Last beat">{when(worker.at)}</Detail>
            {worker.roles.includes('jobs') && (
              <>
                <Detail label="Submission recovery last finished" empty="None at the last beat">
                  {when(worker.loops.recovery)}
                </Detail>
                <Detail label="Evidence updates last finished" empty="None at the last beat">
                  {when(worker.loops.evidence)}
                </Detail>
              </>
            )}
          </dl>
        </li>
      ))}
    </ul>
  );
}

function Snapshot() {
  const { data, error, loading, reload } = useResource(adminApi.operations);
  if (!data) {
    return loading ? (
      <Skeleton label="Checking the platform…" lines={6} />
    ) : (
      <ErrorState title="Couldn't check the platform" error={error} onRetry={reload} />
    );
  }
  const { api, workers, queues, submissions, evidence, emailDelivery } = data;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">Checked {formatDateTime(data.checkedAt)}</p>
        <Button variant="secondary" loading={loading} onClick={reload}>
          Check again
        </Button>
      </div>
      {error && (
        <Alert tone="warning" title="Showing the last check">
          {errorMessage(error)}
        </Alert>
      )}
      <Section title="API" description="This says nothing about the worker or the sandbox.">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Database">{REACH[api.database]}</Detail>
          <Detail label="Redis">{REACH[api.redis]}</Detail>
        </dl>
      </Section>
      <Section
        title="Workers"
        description="A beat shows a running process, not that its jobs succeed."
      >
        <Workers workers={workers} />
      </Section>
      <Section
        title="Submissions"
        description="Waiting work is normal. It grows if no worker can use a sandbox."
      >
        {submissions ? (
          <dl className="grid gap-4 sm:grid-cols-2">
            <Detail label="Queued">{submissions.queued}</Detail>
            <Detail label="Oldest queued" empty="None">
              {when(submissions.oldestQueuedAt)}
            </Detail>
            <Detail label="Being processed">{submissions.processing}</Detail>
            <Detail label="With an expired lease">{submissions.leaseExpired}</Detail>
            <Detail label="Couldn’t be graded">{submissions.internalErrors}</Detail>
          </dl>
        ) : (
          <Unknown what="Submission status" />
        )}
      </Section>
      <Section
        title="Queues"
        description="Finished and failed jobs aren’t kept here. Delayed email jobs are waiting to be retried."
      >
        {queues ? (
          <dl className="grid gap-4 sm:grid-cols-3">
            {Object.entries(queues).map(([name, counts]) => (
              <Detail key={name} label={QUEUE_LABELS[name] ?? name}>
                {counts.waiting} waiting, {counts.active ?? 0} being processed, {counts.delayed}{' '}
                delayed
              </Detail>
            ))}
          </dl>
        ) : (
          <Unknown what="Queue status" />
        )}
      </Section>
      <Section
        title="Email"
        description="Accepted means handed to the mail transport, not delivered to an inbox."
      >
        {emailDelivery ? (
          <dl className="grid gap-4 sm:grid-cols-2">
            <Detail label={`Accepted, last ${emailDelivery.days} days`}>
              {emailDelivery.accepted}
            </Detail>
            <Detail label="Attempts retried">{emailDelivery.retried}</Detail>
            <Detail label="Given up">{emailDelivery.failed}</Detail>
            <Detail label="Not sent on purpose">{emailDelivery.dropped}</Detail>
          </dl>
        ) : (
          <Unknown what="Email status" />
        )}
      </Section>
      <Section title="Evidence">
        {evidence ? (
          <dl className="grid gap-4 sm:grid-cols-2">
            <Detail label="Students waiting">{evidence.pending}</Detail>
            <Detail label="Failing, being retried">{evidence.failing}</Detail>
          </dl>
        ) : (
          <Unknown what="Evidence status" />
        )}
      </Section>
    </>
  );
}

/** /admin/operations: a snapshot, refreshed only when asked. */
export default function OperationsPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Operations">A snapshot, not monitoring: nothing here alerts.</PageHeader>
      <Snapshot />
    </div>
  );
}
