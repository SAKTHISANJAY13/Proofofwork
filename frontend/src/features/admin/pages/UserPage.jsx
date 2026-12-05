import { useCallback } from 'react';
import { Link, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import Alert from '../../../components/Alert.jsx';
import Detail from '../../../components/Detail.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import OrgStatusBadge from '../../../components/OrgStatusBadge.jsx';
import Section from '../../../components/Section.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDate, formatDateTime } from '../../../utils/formatDate.js';
import { adminApi } from '../api.js';
import AccountActions from '../components/AccountActions.jsx';
import AuditEntry from '../components/AuditEntry.jsx';
import PageHeader from '../components/PageHeader.jsx';
import { ROLE_LABELS, USER_STATUS_LABELS } from '../labels.js';

function Account({ id }) {
  const load = useCallback((options) => adminApi.user(id, options), [id]);
  const { data: account, error, loading, reload, setData } = useResource(load);

  if (!account) {
    return loading ? (
      <Skeleton label="Loading the account…" lines={5} />
    ) : (
      <ErrorState title="Couldn't load the account" error={error} onRetry={reload} />
    );
  }
  const { organization } = account;
  return (
    <>
      <PageHeader title={account.fullName}>
        {ROLE_LABELS[account.role]} · {USER_STATUS_LABELS[account.status]}
      </PageHeader>
      {error && (
        <Alert tone="warning" title="Showing the last loaded details">
          {errorMessage(error)}
        </Alert>
      )}
      <Section title="Account">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Email">
            <span className="break-all">{account.email}</span>
          </Detail>
          <Detail label="Email verified">{account.emailVerified ? 'Yes' : 'No'}</Detail>
          <Detail label="Created">{formatDate(account.createdAt)}</Detail>
          <Detail label="Last sign-in" empty="Never">
            {account.lastSignInAt && formatDateTime(account.lastSignInAt)}
          </Detail>
          <Detail label="Sessions not signed out">{account.liveSessions}</Detail>
        </dl>
      </Section>
      {organization && (
        <Section title="Organization">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Link
              to={`/admin/organizations/${organization.id}`}
              className="text-accent hover:underline"
            >
              {organization.name}
            </Link>
            <span className="text-muted">
              {organization.role === 'OWNER' ? 'Owner' : 'Recruiter'}
            </span>
            <OrgStatusBadge status={organization.status} />
          </p>
        </Section>
      )}
      <AccountActions account={account} onChanged={setData} onOutOfDate={reload} />
      <Section title="History" description="Audited actions about this account, newest first.">
        {account.history.length === 0 ? (
          <p className="text-sm text-muted">Nothing recorded.</p>
        ) : (
          <ul className="divide-y divide-line">
            {account.history.map((entry) => (
              <AuditEntry key={entry.id} entry={entry} />
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

/** /admin/users/:id */
export default function UserPage() {
  const { id } = useParams();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link
        to="/admin/users"
        className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" /> Back to users
      </Link>
      <Account key={id} id={id} />
    </div>
  );
}
