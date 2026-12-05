import { useState } from 'react';
import { Link } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import PasswordField from '../../../components/PasswordField.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { authApi } from '../api.js';
import AuthCard from '../AuthCard.jsx';
import { useHashToken } from '../useHashToken.js';
import { PASSWORD_MIN, compact, validateNewPassword } from '../validation.js';
import { buttonClass } from '../../../components/styles.js';
import Form from '../../../components/Form.jsx';

export default function ResetPasswordPage() {
  const token = useHashToken();
  const [form, setForm] = useState({ password: '', confirm: '' });
  const [errors, setErrors] = useState({});
  const [phase, setPhase] = useState(token ? 'form' : 'invalid');
  const [submit, { submitting, error }] = useSubmit(authApi.resetPassword);

  const update = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  async function onSubmit(e) {
    e.preventDefault();
    const found = compact({
      password: validateNewPassword(form.password),
      confirm: form.confirm === form.password ? null : "Passwords don't match.",
    });
    setErrors(found);
    if (Object.keys(found).length) return;
    const res = await submit(token, form.password);
    if (res.ok) return setPhase('done');
    if (res.error.code === 'TOKEN_INVALID') return setPhase('invalid');
    if (res.error.code === 'WEAK_PASSWORD') setErrors({ password: res.error.message });
  }

  if (phase === 'done') {
    return (
      <AuthCard
        focusTitle
        title="Password updated"
        description="For your security, every device has been signed out."
      >
        <Link to="/login" className={buttonClass('primary', 'w-full')}>
          Sign in with your new password
        </Link>
      </AuthCard>
    );
  }

  if (phase === 'invalid') {
    return (
      <AuthCard
        focusTitle={Boolean(token)}
        title="This link is invalid or has expired"
        description="Reset links work once and expire after 30 minutes."
      >
        <Link to="/forgot-password" className="text-sm text-accent hover:underline">
          Request a new reset link
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Choose a new password">
      <Form onSubmit={onSubmit} className="space-y-4">
        {error && error.code !== 'WEAK_PASSWORD' && (
          <Alert tone="error">{errorMessage(error)}</Alert>
        )}
        <PasswordField
          id="new-password"
          label="New password"
          autoComplete="new-password"
          hint={`At least ${PASSWORD_MIN} characters. Passphrases welcome.`}
          value={form.password}
          onChange={update('password')}
          error={errors.password}
        />
        <PasswordField
          id="confirm-password"
          label="Confirm new password"
          autoComplete="new-password"
          value={form.confirm}
          onChange={update('confirm')}
          error={errors.confirm}
        />
        <Button type="submit" loading={submitting} className="w-full">
          Update password
        </Button>
      </Form>
    </AuthCard>
  );
}
