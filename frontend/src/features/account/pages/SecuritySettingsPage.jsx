import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import PasswordField from '../../../components/PasswordField.jsx';
import Section from '../../../components/Section.jsx';
import TextField from '../../../components/TextField.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import ResendVerificationButton from '../../auth/ResendVerificationButton.jsx';
import { useAuth } from '../../auth/useAuth.js';
import { PASSWORD_MIN, compact, validateNewPassword } from '../../auth/validation.js';
import Form from '../../../components/Form.jsx';

function EmailStatus() {
  const { user } = useAuth();
  return (
    <Section title="Email address" description={user.email}>
      {user.emailVerified ? (
        <p className="inline-flex items-center gap-2 text-sm text-success">
          <CircleCheck className="size-4" aria-hidden="true" /> Verified
        </p>
      ) : (
        <div className="space-y-3">
          <p className="inline-flex items-center gap-2 text-sm text-warning">
            <TriangleAlert className="size-4" aria-hidden="true" /> Not verified yet
          </p>
          <div>
            <ResendVerificationButton />
          </div>
        </div>
      )}
    </Section>
  );
}

function ChangePassword() {
  const { changePassword } = useAuth();
  const empty = { currentPassword: '', newPassword: '', confirm: '' };
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState({});
  const [done, setDone] = useState(false);
  const [submit, { submitting, error }] = useSubmit(changePassword);

  const update = (field) => (e) => {
    setDone(false);
    setForm((f) => ({ ...f, [field]: e.target.value }));
  };

  async function onSubmit(e) {
    e.preventDefault();
    const found = compact({
      currentPassword: form.currentPassword ? null : 'Enter your current password.',
      newPassword: validateNewPassword(form.newPassword),
      confirm: form.confirm === form.newPassword ? null : "Passwords don't match.",
    });
    setErrors(found);
    if (Object.keys(found).length) return;
    const res = await submit({
      currentPassword: form.currentPassword,
      newPassword: form.newPassword,
    });
    if (res.ok) {
      setForm(empty);
      setDone(true);
    } else if (res.error.code === 'INVALID_CREDENTIALS') {
      setErrors({ currentPassword: 'Your current password is incorrect.' });
    } else if (res.error.code === 'WEAK_PASSWORD') {
      setErrors({ newPassword: res.error.message });
    }
  }

  const showFormError = error && !['INVALID_CREDENTIALS', 'WEAK_PASSWORD'].includes(error.code);

  return (
    <Section title="Password" description="Changing your password signs out every other device.">
      <Form onSubmit={onSubmit} className="max-w-sm space-y-4">
        {done && (
          <Alert tone="success" title="Password changed">
            You're still signed in here. Other devices have been signed out.
          </Alert>
        )}
        {showFormError && <Alert tone="error">{errorMessage(error)}</Alert>}
        <PasswordField
          id="current-password"
          label="Current password"
          autoComplete="current-password"
          value={form.currentPassword}
          onChange={update('currentPassword')}
          error={errors.currentPassword}
        />
        <PasswordField
          id="new-password"
          label="New password"
          autoComplete="new-password"
          hint={`At least ${PASSWORD_MIN} characters.`}
          value={form.newPassword}
          onChange={update('newPassword')}
          error={errors.newPassword}
        />
        <PasswordField
          id="confirm-password"
          label="Confirm new password"
          autoComplete="new-password"
          value={form.confirm}
          onChange={update('confirm')}
          error={errors.confirm}
        />
        <Button type="submit" loading={submitting}>
          Change password
        </Button>
      </Form>
    </Section>
  );
}

/** What deleting removes, for each kind of account. */
const DELETES = {
  STUDENT:
    "Permanently deletes your account, profile, sign-in sessions and all submissions, including your source code. This can't be undone.",
  EMPLOYER:
    "Permanently deletes your account and sign-in sessions, and removes you from your organization. If you're its only member, the organization is deleted too. This can't be undone.",
};

/** The server accepted the password, then it was changed before the deletion finished. */
const passwordChanged = (error) => error?.details?.reason === 'PASSWORD_CHANGED';

function DeleteAccount() {
  const { deleteAccount, user } = useAuth();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState('');
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState(null);
  const [submit, { submitting, error }] = useSubmit(deleteAccount);

  if (user.role === 'ADMIN') {
    return (
      <Section title="Delete account" tone="danger">
        <p className="text-sm text-muted">
          Administrator accounts can't be deleted from the web app.
        </p>
      </Section>
    );
  }

  const ready = confirm === 'DELETE' && password.length > 0;

  async function onSubmit(e) {
    e.preventDefault();
    if (!ready) return;
    setPasswordError(null);
    const res = await submit(password);
    if (res.ok) return navigate('/', { replace: true });
    // What was typed is the old password now: clear it so it is entered again.
    if (passwordChanged(res.error)) setPassword('');
    else if (res.error.code === 'INVALID_CREDENTIALS') {
      setPasswordError('Your password is incorrect.');
    }
  }

  return (
    <Section title="Delete account" tone="danger" description={DELETES[user.role]}>
      <Form onSubmit={onSubmit} className="max-w-sm space-y-4">
        {error?.code === 'LAST_OWNER' && (
          <Alert tone="error" title="Your organization needs an owner">
            {error.message}{' '}
            <Link to="/employer/organization/members" className="text-accent hover:underline">
              Go to members
            </Link>
          </Alert>
        )}
        {passwordChanged(error) && (
          <Alert tone="error" title="Your account wasn't deleted">
            Your password changed after you confirmed. Enter your current password to try again. You
            may be asked to sign in first.
          </Alert>
        )}
        {error && !['INVALID_CREDENTIALS', 'LAST_OWNER'].includes(error.code) && (
          <Alert tone="error">{errorMessage(error)}</Alert>
        )}
        <TextField
          id="delete-confirm"
          label='Type "DELETE" to confirm'
          autoComplete="off"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <PasswordField
          id="delete-password"
          label="Your password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={passwordError}
        />
        <Button type="submit" variant="danger" loading={submitting} disabled={!ready}>
          Permanently delete my account
        </Button>
      </Form>
    </Section>
  );
}

export default function SecuritySettingsPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Account security</h1>
        <p className="mt-1 text-sm text-muted">Manage how you sign in to ProofWork.</p>
      </header>
      <EmailStatus />
      <ChangePassword />
      <DeleteAccount />
    </div>
  );
}
