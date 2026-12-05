import { useState } from 'react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Select from '../../../components/Select.jsx';
import TextField from '../../../components/TextField.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { fieldErrors } from '../../../services/errors.js';
import { organizationsApi } from '../api.js';
import { inviteErrorMessage } from '../errors.js';
import { ROLE_LABELS } from '../roles.js';
import { validateInviteEmail } from '../validation.js';
import Form from '../../../components/Form.jsx';

const ROLE_OPTIONS = [
  { value: 'RECRUITER', label: ROLE_LABELS.RECRUITER },
  { value: 'OWNER', label: ROLE_LABELS.OWNER },
];

/** Refusals that are about the address typed, shown beside that field. */
const ADDRESS_ERRORS = {
  ALREADY_MEMBER: 'This person is already a member of your organization.',
  INVITE_EXISTS: 'This address already has a pending invitation. Use “Resend” below.',
};

/**
 * Invite someone by email. The result never says whether the address has an account.
 *
 * @param {object} props
 * @param {(draft: { email: string, role: string }) => void} props.onDraftChange
 */
export default function InviteForm({ orgId, draft, onDraftChange, onSent, onFailed }) {
  const [errors, setErrors] = useState({});
  const [submit, { submitting, error }] = useSubmit(organizationsApi.createInvite);

  const set = (field) => (event) => onDraftChange({ ...draft, [field]: event.target.value });

  async function onSubmit(event) {
    event.preventDefault();
    const email = draft.email.trim().toLowerCase();
    const problem = validateInviteEmail(email);
    setErrors(problem ? { email: problem } : {});
    if (problem) return;

    const res = await submit(orgId, { email, role: draft.role });
    if (res.ok) {
      onDraftChange({ email: '', role: draft.role });
      return onSent(res.result);
    }
    const address = ADDRESS_ERRORS[res.error.code];
    setErrors(address ? { email: address } : fieldErrors(res.error));
    onFailed(res.error);
  }

  const showFormError = error && !ADDRESS_ERRORS[error.code] && error.code !== 'VALIDATION_ERROR';

  return (
    <Form onSubmit={onSubmit} aria-label="Invite someone" className="space-y-4">
      {showFormError && (
        <Alert tone="error" title="Invitation not sent">
          {inviteErrorMessage(error)}
        </Alert>
      )}
      <fieldset disabled={submitting} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
          <TextField
            id="invite-email"
            label="Email address"
            type="email"
            autoComplete="off"
            hint="They'll need an employer account with this address."
            value={draft.email}
            onChange={set('email')}
            error={errors.email}
          />
          <Select
            id="invite-role"
            label="Role"
            options={ROLE_OPTIONS}
            value={draft.role}
            onChange={set('role')}
            error={errors.role}
          />
        </div>
        <Button type="submit" loading={submitting}>
          Send invitation
        </Button>
      </fieldset>
    </Form>
  );
}
