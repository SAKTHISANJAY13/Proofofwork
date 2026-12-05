import { Link } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Detail from '../../../components/Detail.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Section from '../../../components/Section.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useAuth } from '../../auth/useAuth.js';
import { adminApi } from '../api.js';
import PageHeader from '../components/PageHeader.jsx';
import { healthNotes } from '../health.js';

const link = 'text-sm text-accent hover:underline';
const total = (byStatus) => byStatus.ACTIVE + byStatus.SUSPENDED;

/**
 * The sections are drawn before the numbers arrive, with a dash for each, so that what
 * is below them doesn't move. A number that isn't known is never shown as zero.
 */
function Counts() {
  const { data, error, loading, reload } = useResource(adminApi.stats);
  if (!data && !loading) {
    return <ErrorState title="Couldn't load the counts" error={error} onRetry={reload} />;
  }
  const { users, organizations, challenges } = data ?? {};
  const suspended = data && users.STUDENT.SUSPENDED + users.EMPLOYER.SUSPENDED;
  const waiting = organizations?.PENDING;
  const unknown = <span aria-hidden="true">–</span>;
  return (
    <>
      <Section title="Waiting for you">
        {data ? (
          <p className="text-sm">
            {waiting === 0
              ? 'No organizations are waiting for review.'
              : `${waiting} ${waiting === 1 ? 'organization is' : 'organizations are'} waiting for review.`}
          </p>
        ) : (
          <p role="status" className="text-sm text-muted">
            Loading counts…
          </p>
        )}
        <Link to="/admin/organizations" className={`mt-3 inline-block ${link}`}>
          Review organizations
        </Link>
      </Section>
      <Section title="Platform">
        <dl className="grid gap-4 sm:grid-cols-3">
          <Detail label="Students">{data ? total(users.STUDENT) : unknown}</Detail>
          <Detail label="Employers">{data ? total(users.EMPLOYER) : unknown}</Detail>
          <Detail label="Suspended accounts">{data ? suspended : unknown}</Detail>
          <Detail label="Approved organizations">{data ? organizations.ACTIVE : unknown}</Detail>
          <Detail label="Published challenges">{data ? challenges.PUBLISHED : unknown}</Detail>
          <Detail label="Never published">{data ? challenges.DRAFT : unknown}</Detail>
        </dl>
        <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
          <Link to="/admin/users" className={link}>
            Manage users
          </Link>
          <Link to="/admin/challenges" className={link}>
            Manage challenges
          </Link>
          <Link to="/admin/evidence" className={link}>
            Skill evidence
          </Link>
        </div>
      </Section>
    </>
  );
}

function Health() {
  const { data, error, loading, reload } = useResource(adminApi.operations);
  const notes = data && healthNotes(data);
  return (
    <Section title="Health">
      {!data ? (
        loading ? (
          <Skeleton label="Checking the platform…" />
        ) : (
          <ErrorState title="Couldn't check the platform" error={error} onRetry={reload} />
        )
      ) : notes.length === 0 ? (
        <p className="text-sm">Nothing stands out in the last check.</p>
      ) : (
        <div className="space-y-2">
          {notes.map((note) => (
            <Alert key={note} tone="warning">
              {note}
            </Alert>
          ))}
        </div>
      )}
      <Link to="/admin/operations" className={`mt-3 inline-block ${link}`}>
        See operations
      </Link>
    </Section>
  );
}

/** /admin */
export default function AdminHomePage() {
  const { user } = useAuth();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Admin workspace">Signed in as {user.fullName}</PageHeader>
      <Counts key={`counts:${user.id}`} />
      <Health key={`health:${user.id}`} />
    </div>
  );
}
