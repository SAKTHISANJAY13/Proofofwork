import { useRef, useState } from 'react';
import { Link } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Section from '../../../components/Section.jsx';
import TextArea from '../../../components/TextArea.jsx';
import { useErrorFocus } from '../../../hooks/useErrorFocus.js';
import { useUnsavedChanges } from '../../../hooks/useUnsavedChanges.js';
import { errorMessage, fieldErrors } from '../../../services/errors.js';
import { adminApi } from '../api.js';
import { ADMIN_LIMITS } from '../limits.js';

/** Suspending an organization's only active owner leaves nobody able to manage it. */
const leavesNoOwner = ({ organization }) =>
  organization?.role === 'OWNER' && organization.otherActiveOwners === 0;

/**
 * Suspend or reactivate one account.
 *
 * @param {object} props
 * @param {(next: object) => void} props.onChanged the account after the change
 * @param {() => void} props.onOutOfDate reload: what is shown is no longer current
 */
export default function AccountActions({ account, onChanged, onOutOfDate }) {
  const { id, fullName, role, status, organization } = account;
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const fields = useRef(null);
  const attempt = useErrorFocus(fields);

  useUnsavedChanges(
    status === 'ACTIVE' && reason.trim()
      ? "You've typed a reason but not sent it. Leave anyway?"
      : null,
  );

  async function run(action, success) {
    setBusy(true);
    setNotice(null);
    try {
      const next = await action();
      setReason('');
      setNotice({ tone: 'success', text: success });
      onChanged(next);
    } catch (error) {
      const invalid = fieldErrors(error).reason;
      if (invalid) setReasonError(invalid);
      else setNotice({ tone: 'error', text: errorMessage(error) });
      if (error.code === 'CONFLICT') onOutOfDate();
    } finally {
      setBusy(false);
    }
  }

  function suspend() {
    attempt();
    const text = reason.trim();
    if (!text) return setReasonError('Give a reason.');
    const orphaned = leavesNoOwner(account)
      ? ` ${organization.name} will have no owner who can sign in.`
      : '';
    if (window.confirm(`Suspend ${fullName}? They are signed out everywhere at once.${orphaned}`)) {
      run(() => adminApi.suspendUser(id, text), `${fullName} was suspended.`);
    }
  }

  function reactivate() {
    if (!window.confirm(`Reactivate ${fullName}? They will be able to sign in again.`)) return;
    run(() => adminApi.reactivateUser(id), `${fullName} was reactivated.`);
  }

  if (role === 'ADMIN') {
    return (
      <Section title="Account status">
        <p className="text-sm text-muted">Administrator accounts can’t be changed here.</p>
      </Section>
    );
  }

  return (
    <Section title="Account status">
      <div ref={fields} className="space-y-4">
        {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
        {leavesNoOwner(account) && (
          <Alert tone="warning" title={`${organization.name} has no other active owner`}>
            Suspending this account doesn’t suspend the organization. If it should be, do that on{' '}
            <Link
              to={`/admin/organizations/${organization.id}`}
              className="text-accent hover:underline"
            >
              its review page
            </Link>
            .
          </Alert>
        )}
        {status === 'ACTIVE' ? (
          <>
            <TextArea
              id="suspend-reason"
              label="Reason for suspending"
              hint="Kept in the audit log for administrators."
              maxLength={ADMIN_LIMITS.REASON_MAX}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                setReasonError(null);
              }}
              error={reasonError}
            />
            <Button variant="danger" loading={busy} onClick={suspend}>
              Suspend account
            </Button>
          </>
        ) : (
          <>
            <p className="text-sm text-muted">
              This account can’t sign in. Reactivating doesn’t restore its old sessions.
            </p>
            <Button loading={busy} onClick={reactivate}>
              Reactivate account
            </Button>
          </>
        )}
      </div>
    </Section>
  );
}
