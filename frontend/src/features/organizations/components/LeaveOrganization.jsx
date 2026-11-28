import { useCallback } from 'react';
import { Link, useNavigate } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Section from '../../../components/Section.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { useAuth } from '../../auth/useAuth.js';
import { organizationsApi } from '../api.js';

/** Why the only owner can't leave, and what they can do instead. */
function SoleOwner({ alone, canChangeRoles }) {
  const members = (
    <Link to="/employer/organization/members" className="text-accent hover:underline">
      Members page
    </Link>
  );
  if (alone) {
    return (
      <p className="text-sm text-muted">
        You're the only member, so you can't leave. Deleting your account in{' '}
        <Link to="/settings/security" className="text-accent hover:underline">
          account security
        </Link>{' '}
        also deletes the organization.
      </p>
    );
  }
  return (
    <p className="text-sm text-muted">
      You're the only owner, so you can't leave.{' '}
      {canChangeRoles ? (
        <>Make another member an owner on the {members} first.</>
      ) : (
        <>
          Roles can only change while the organization is approved. To delete your account, first
          remove the other members on the {members}.
        </>
      )}
    </p>
  );
}

export default function LeaveOrganization({ membership, onReload }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { organization, role } = membership;
  const load = useCallback(
    (options) => organizationsApi.listMembers(organization.id, options),
    [organization.id],
  );
  const { data: members, error, loading, reload } = useResource(load);
  const [leave, leaving] = useSubmit(organizationsApi.removeMember);

  async function onLeave() {
    if (!window.confirm(`Leave ${organization.name}? You'll lose access immediately.`)) return;
    const res = await leave(organization.id, user.id);
    if (res.ok) {
      // The layout drops the membership once it has arrived on the overview. Doing it
      // from here could happen first, while this page (which needs it) is on screen.
      return navigate('/employer', { replace: true, state: { left: true } });
    }
    reload();
    onReload();
  }

  const soleOwner =
    role === 'OWNER' && members && !members.some((m) => m.role === 'OWNER' && m.userId !== user.id);

  return (
    <Section title="Leave organization" tone="danger">
      <div className="space-y-3">
        {leaving.error && <Alert tone="error">{errorMessage(leaving.error)}</Alert>}
        {!members && loading && <Spinner label="Checking the members…" />}
        {!members && error && (
          <ErrorState title="Couldn't check the members" error={error} onRetry={reload} />
        )}
        {members &&
          (soleOwner ? (
            <SoleOwner
              alone={members.length === 1}
              canChangeRoles={organization.status === 'ACTIVE'}
            />
          ) : (
            <>
              <p className="text-sm text-muted">
                You'll lose access immediately
                {role === 'OWNER' && ', and invitations you sent will be cancelled'}.
              </p>
              <Button variant="danger" loading={leaving.submitting} onClick={onLeave}>
                Leave organization
              </Button>
            </>
          ))}
      </div>
    </Section>
  );
}
