import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { organizationsApi } from '../api.js';
import { submitErrorMessage } from '../errors.js';
import { permissionsFor } from '../roles.js';

function Reason({ note }) {
  if (!note) return null;
  return (
    <p className="mt-2 border-l-2 border-line pl-3 break-words whitespace-pre-line text-fg">
      <span className="sr-only">Reviewer's reason: </span>
      {note}
    </p>
  );
}

/** "Send for review again", for the owner of a rejected organization. */
function Resubmit({ orgId, onChanged, onStale }) {
  const [submit, { submitting, error }] = useSubmit(organizationsApi.resubmit);

  async function onClick() {
    const res = await submit(orgId);
    if (res.ok) return onChanged(res.result);
    if (res.error.code !== 'RATE_LIMITED') onStale();
  }

  return (
    <div className="space-y-2">
      {error && <Alert tone="error">{submitErrorMessage(error)}</Alert>}
      <Button loading={submitting} onClick={onClick}>
        Send for review again
      </Button>
    </div>
  );
}

/**
 * What the organization's status means for this member, and what they can do about it.
 */
export default function StatusNotice({ membership, onChanged, onReload }) {
  const { organization } = membership;
  const can = permissionsFor(membership);

  switch (organization.status) {
    case 'PENDING':
      return (
        <div className="space-y-3">
          <Alert title="Waiting for review">
            An administrator is checking your organization. Inviting people and changing roles
            become available once it's approved.
            {can.owner && ' You can still correct the details while you wait.'}
          </Alert>
          <Button variant="secondary" onClick={onReload}>
            Check status
          </Button>
        </div>
      );
    case 'REJECTED':
      return (
        <div className="space-y-3">
          <Alert tone="warning" title="Your organization wasn't approved">
            {can.owner
              ? 'Update the details if needed, then send it for review again.'
              : 'An owner needs to update the details and send it for review again.'}
            <Reason note={organization.reviewNote} />
          </Alert>
          {can.resubmit && (
            <Resubmit orgId={organization.id} onChanged={onChanged} onStale={onReload} />
          )}
        </div>
      );
    case 'SUSPENDED':
      return (
        <Alert tone="warning" title="This organization is suspended">
          Details, roles and invitations can't be changed.
          {can.removeMembers
            ? ' You can still remove members and cancel invitations.'
            : ' You can still leave the organization.'}
          <Reason note={organization.reviewNote} />
        </Alert>
      );
    default:
      return null;
  }
}
