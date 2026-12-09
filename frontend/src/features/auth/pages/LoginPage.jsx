import { useState } from 'react';
import { Link } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import PasswordField from '../../../components/PasswordField.jsx';
import TextField from '../../../components/TextField.jsx';
import { isCodeExecutionDisabled, WAKE_NOTE } from '../../../config/hosting.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import AuthCard from '../AuthCard.jsx';
import { useAuth } from '../useAuth.js';
import { compact, validateEmail } from '../validation.js';
import Form from '../../../components/Form.jsx';

export default function LoginPage() {
  const { login } = useAuth();
  const [form, setForm] = useState({ email: '', password: '' });
  const [errors, setErrors] = useState({});
  const [submit, { submitting, error }] = useSubmit(login);

  const update = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  async function onSubmit(e) {
    e.preventDefault();
    const found = compact({
      email: validateEmail(form.email),
      password: form.password ? null : 'Enter your password.',
    });
    setErrors(found);
    if (Object.keys(found).length) return;
    // On success the auth state changes and <GuestOnly> redirects (to ?next or home).
    await submit({ email: form.email.trim(), password: form.password });
  }

  return (
    <AuthCard
      title="Sign in to ProofWork"
      footer={
        <>
          New to ProofWork?{' '}
          <Link to="/register" className="text-accent hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      <Form onSubmit={onSubmit} className="space-y-4">
        {error && (
          <Alert tone="error" title="Couldn't sign you in">
            {errorMessage(error)}
          </Alert>
        )}
        <TextField
          id="email"
          label="Email"
          type="email"
          autoComplete="email"
          value={form.email}
          onChange={update('email')}
          error={errors.email}
        />
        <PasswordField
          id="password"
          label="Password"
          autoComplete="current-password"
          value={form.password}
          onChange={update('password')}
          error={errors.password}
        />
        <div className="flex justify-end">
          <Link to="/forgot-password" className="text-sm text-accent hover:underline">
            Forgot your password?
          </Link>
        </div>
        <Button type="submit" loading={submitting} className="w-full">
          Sign in
        </Button>
        {isCodeExecutionDisabled() && <p className="text-sm text-muted">{WAKE_NOTE}</p>}
      </Form>
    </AuthCard>
  );
}
