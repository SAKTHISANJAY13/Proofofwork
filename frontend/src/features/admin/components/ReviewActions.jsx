import { useRef, useState } from 'react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Section from '../../../components/Section.jsx';
import TextArea from '../../../components/TextArea.jsx';
import { useErrorFocus } from '../../../hooks/useErrorFocus.js';
import { useUnsavedChanges } from '../../../hooks/useUnsavedChanges.js';
import { errorMessage, fieldErrors } from '../../../services/errors.js';
import { ORG_LIMITS, validateReason } from '../../organizations/validation.js';
import { reviewApi } from '../api.js';

/** Why a decision was refused, when the organization is no longer as it was shown. */
const OUT_OF_DATE = {
  STALE_REVIEW:
    'This organization changed after you opened it. Check the details below and decide again.',
  CONFLICT: "This organization's status has changed. Check it below.",
};

const REASON_COPY = {
  PENDING: {
    label: 'Reason for not approving',
    hint: 'The owner sees this. Needed only if you reject.',
  },
  ACTIVE: { label: 'Reason for suspending', hint: 'Members of the organization see this.' },
};

/**
 * The decisions open for the organization's status.
 *
 * @param {object} props
 * @param {(next: object) => void} props.onDecided the organization after the decision
 * @param {() => void} props.onOutOfDate reload: what is shown is no longer current
 */
export default function ReviewActions({ organization, onDecided, onOutOfDate }) {
  const { id, name, status, revision } = organization;
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const copy = REASON_COPY[status];
  const fields = useRef(null);
  const attempt = useErrorFocus(fields);

  useUnsavedChanges(
    copy && reason.trim() ? "You've typed a reason but not sent it. Leave anyway?" : null,
  );

  async function decide(key, action, success) {
    setBusy(key);
    setNotice(null);
    try {
      const next = await action();
      setReason('');
      setNotice({ tone: 'success', text: success });
      onDecided(next);
    } catch (error) {
      const invalidReason = fieldErrors(error).reason;
      if (invalidReason) setReasonError(invalidReason);
      else setNotice({ tone: 'error', text: OUT_OF_DATE[error.code] ?? errorMessage(error) });
      if (OUT_OF_DATE[error.code]) onOutOfDate();
    } finally {
      setBusy(null);
    }
  }

  function approve() {
    if (!window.confirm(`Approve ${name}? Its owners will be able to invite their team.`)) return;
    decide('approve', () => reviewApi.approve(id, revision), `${name} was approved.`);
  }

  function reactivate() {
    if (!window.confirm(`Reactivate ${name}?`)) return;
    decide('reactivate', () => reviewApi.reactivate(id), `${name} was reactivated.`);
  }

  /** Reject and suspend both need a reason. */
  function withReason(kind) {
    attempt();
    const problem = validateReason(reason);
    setReasonError(problem);
    if (problem) return;
    const text = reason.trim();
    if (kind === 'reject') {
      if (!window.confirm(`Reject ${name}?`)) return;
      decide(kind, () => reviewApi.reject(id, revision, text), `${name} was not approved.`);
    } else {
      if (!window.confirm(`Suspend ${name}? Its members lose the ability to make changes.`)) return;
      decide(kind, () => reviewApi.suspend(id, text), `${name} was suspended.`);
    }
  }

  return (
    <Section title="Decision">
      <div ref={fields} className="space-y-4">
        {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

        {copy && (
          <TextArea
            id="review-reason"
            label={copy.label}
            hint={copy.hint}
            maxLength={ORG_LIMITS.REASON_MAX}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setReasonError(null);
            }}
            error={reasonError}
          />
        )}

        {status === 'PENDING' && (
          <div className="flex flex-wrap gap-2">
            <Button loading={busy === 'approve'} disabled={Boolean(busy)} onClick={approve}>
              Approve
            </Button>
            <Button
              variant="danger"
              loading={busy === 'reject'}
              disabled={Boolean(busy)}
              onClick={() => withReason('reject')}
            >
              Reject
            </Button>
          </div>
        )}
        {status === 'ACTIVE' && (
          <Button
            variant="danger"
            loading={busy === 'suspend'}
            disabled={Boolean(busy)}
            onClick={() => withReason('suspend')}
          >
            Suspend
          </Button>
        )}
        {status === 'SUSPENDED' && (
          <Button loading={busy === 'reactivate'} disabled={Boolean(busy)} onClick={reactivate}>
            Reactivate
          </Button>
        )}
        {status === 'REJECTED' && (
          <p className="text-sm text-muted">
            Nothing to decide until an owner sends it for review again.
          </p>
        )}
      </div>
    </Section>
  );
}
