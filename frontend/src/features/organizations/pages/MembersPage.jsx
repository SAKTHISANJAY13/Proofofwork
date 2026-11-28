import { useCallback, useState } from 'react';
import Alert from '../../../components/Alert.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Section from '../../../components/Section.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { errorMessage } from '../../../services/errors.js';
import { useAuth } from '../../auth/useAuth.js';
import { organizationsApi } from '../api.js';
import InvitationsSection from '../components/InvitationsSection.jsx';
import MemberList from '../components/MemberList.jsx';
import { permissionsFor } from '../roles.js';
import { useOrganization } from '../useOrganization.js';

function description(can, status) {
  if (!can.owner) return 'Only owners can manage members and invitations.';
  if (!can.changeRoles) {
    return status === 'SUSPENDED'
      ? "Roles can't change while the organization is suspended. You can still remove members."
      : 'Roles can change once the organization is approved. You can still remove members.';
  }
  return 'Owners manage the organization. Recruiters can view it.';
}

function Members({ membership, reloadMembership }) {
  const { user } = useAuth();
  const { organization } = membership;
  const can = permissionsFor(membership);

  const load = useCallback(
    (options) => organizationsApi.listMembers(organization.id, options),
    [organization.id],
  );
  const { data: members, error, loading, reload } = useResource(load);
  const [busy, setBusy] = useState(null); // "userId:action"
  const [notice, setNotice] = useState(null); // { tone, text }
  const [changes, setChanges] = useState(0);

  /** Losing access shows up as a failed request: re-read who we are. */
  function accessChanged() {
    reload();
    reloadMembership();
  }

  async function run(key, action, success) {
    setBusy(key);
    setNotice(null);
    try {
      await action();
      setNotice({ tone: 'success', text: success });
      setChanges((n) => n + 1); // invitations may have been cancelled too
      accessChanged();
    } catch (failure) {
      setNotice({ tone: 'error', text: errorMessage(failure) });
      accessChanged();
    } finally {
      setBusy(null);
    }
  }

  function changeRole(member, role) {
    const self = member.userId === user.id;
    const question = self
      ? "Step down to recruiter? You won't be able to manage the organization, and invitations you sent will be cancelled."
      : role === 'OWNER'
        ? `Make ${member.fullName} an owner? Owners can manage everything, including removing you.`
        : `Make ${member.fullName} a recruiter? Invitations they sent will be cancelled.`;
    if (!window.confirm(question)) return;
    run(
      `${member.userId}:role`,
      () => organizationsApi.changeRole(organization.id, member.userId, role),
      self
        ? "You're now a recruiter."
        : `${member.fullName} is now ${role === 'OWNER' ? 'an owner' : 'a recruiter'}.`,
    );
  }

  function remove(member) {
    if (
      !window.confirm(
        `Remove ${member.fullName} from ${organization.name}? They lose access immediately, and invitations they sent are cancelled.`,
      )
    ) {
      return;
    }
    run(
      `${member.userId}:remove`,
      () => organizationsApi.removeMember(organization.id, member.userId),
      `${member.fullName} was removed.`,
    );
  }

  const alone = members?.length === 1;

  return (
    <>
      <Section title="Members" description={description(can, organization.status)}>
        <div className="space-y-4">
          {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
          {!members && loading && <Spinner label="Loading members…" />}
          {!members && error && (
            <ErrorState title="Couldn't load members" error={error} onRetry={accessChanged} />
          )}
          {members && error && (
            <Alert tone="warning" title="Showing the last loaded members">
              {errorMessage(error)}
            </Alert>
          )}
          {members && (
            <MemberList
              members={members}
              currentUserId={user.id}
              can={can}
              busy={busy}
              onChangeRole={changeRole}
              onRemove={remove}
            />
          )}
          {alone && (
            <p className="text-sm text-muted">
              You're the only member.
              {can.invite && ' Invite your colleagues below.'}
            </p>
          )}
        </div>
      </Section>

      {can.manageInvites && (
        <InvitationsSection
          orgId={organization.id}
          can={can}
          suspended={organization.status === 'SUSPENDED'}
          refreshKey={changes}
          onAccessChanged={reloadMembership}
        />
      )}
    </>
  );
}

/** /employer/organization/members */
export default function MembersPage() {
  const { membership, reload } = useOrganization();
  return (
    <Members key={membership.organization.id} membership={membership} reloadMembership={reload} />
  );
}
