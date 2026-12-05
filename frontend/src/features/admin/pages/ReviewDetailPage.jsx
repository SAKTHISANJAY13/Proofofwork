import { useCallback } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import Alert from '../../../components/Alert.jsx';
import Detail from '../../../components/Detail.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import ExternalLink from '../../../components/ExternalLink.jsx';
import OrgStatusBadge from '../../../components/OrgStatusBadge.jsx';
import Section from '../../../components/Section.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDate } from '../../../utils/formatDate.js';
import { reviewApi } from '../api.js';
import ReviewActions from '../components/ReviewActions.jsx';

const HISTORY_LABELS = {
  ORG_CREATED: 'Created',
  ORG_RESUBMITTED: 'Sent for review again',
  ORG_APPROVED: 'Approved',
  ORG_REJECTED: 'Not approved',
  ORG_SUSPENDED: 'Suspended',
  ORG_REACTIVATED: 'Reactivated',
};

function Review({ id }) {
  const load = useCallback((options) => reviewApi.get(id, options), [id]);
  const { data: org, error, loading, reload, setData } = useResource(load);

  if (!org) {
    return loading ? (
      <Spinner label="Loading the organization…" />
    ) : (
      <ErrorState title="Couldn't load the organization" error={error} onRetry={reload} />
    );
  }

  return (
    <>
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight break-words">{org.name}</h1>
        <OrgStatusBadge status={org.status} />
      </header>
      {error && (
        <Alert tone="warning" title="Showing the last loaded details">
          {errorMessage(error)}
        </Alert>
      )}

      <Section title="Submitted details">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Name">{org.name}</Detail>
          <Detail label="Website">{org.website && <ExternalLink href={org.website} />}</Detail>
          <div className="sm:col-span-2">
            <Detail label="Description">
              {org.description && <span className="whitespace-pre-line">{org.description}</span>}
            </Detail>
          </div>
          <Detail label="Submitted">{formatDate(org.submittedAt)}</Detail>
          {org.reviewNote && (
            <Detail label="Current reason">
              <span className="whitespace-pre-line">{org.reviewNote}</span>
            </Detail>
          )}
        </dl>
      </Section>

      <Section title="Owners">
        <ul className="space-y-3">
          {org.owners.map((owner) => (
            <li key={owner.userId} className="text-sm">
              <p className="font-medium break-words">{owner.fullName}</p>
              <p className="text-xs break-words text-muted">
                {owner.email} · {owner.emailVerified ? 'Email verified' : 'Email not verified'}
              </p>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Members" description="Only the organization’s owners can change these.">
        <ul className="divide-y divide-line">
          {(org.members ?? []).map((member) => (
            <li key={member.userId} className="py-2 text-sm">
              <Link to={`/admin/users/${member.userId}`} className="text-accent hover:underline">
                {member.fullName}
              </Link>
              <p className="text-xs break-words text-muted">
                {member.email} · {member.role === 'OWNER' ? 'Owner' : 'Recruiter'}
                {member.accountStatus === 'SUSPENDED' && ' · Account suspended'}
              </p>
            </li>
          ))}
        </ul>
      </Section>

      <ReviewActions organization={org} onDecided={setData} onOutOfDate={reload} />

      <Section title="History">
        {org.history.length === 0 && <p className="text-sm text-muted">Nothing recorded.</p>}
        <ol className="space-y-3">
          {org.history.map((entry, index) => (
            <li key={`${entry.at}:${index}`} className="text-sm">
              <p>
                <span className="font-medium">{HISTORY_LABELS[entry.action] ?? entry.action}</span>{' '}
                <span className="text-muted">· {formatDate(entry.at)}</span>
              </p>
              {entry.reason && (
                <p className="mt-1 break-words whitespace-pre-line text-muted">{entry.reason}</p>
              )}
            </li>
          ))}
        </ol>
      </Section>
    </>
  );
}

/** /admin/organizations/:id */
export default function ReviewDetailPage() {
  const { id } = useParams();
  const { state } = useLocation();
  const back = `/admin/organizations${state?.status ? `?status=${state.status}` : ''}`;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link
        to={back}
        className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" /> Back to the list
      </Link>
      <Review key={id} id={id} />
    </div>
  );
}
