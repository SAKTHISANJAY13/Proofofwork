import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Briefcase, GraduationCap } from 'lucide-react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import PasswordField from '../../../components/PasswordField.jsx';
import TextField from '../../../components/TextField.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage, fieldErrors } from '../../../services/errors.js';
import { authApi } from '../api.js';
import AuthCard from '../AuthCard.jsx';
import {
  PASSWORD_MIN,
  compact,
  validateEmail,
  validateFullName,
  validateNewPassword,
} from '../validation.js';
import Form from '../../../components/Form.jsx';

const ROLE_OPTIONS = [
  {
    value: 'STUDENT',
    label: 'Student',
    description: 'Prove your skills by solving challenges',
    icon: GraduationCap,
  },
  {
    value: 'EMPLOYER',
    label: 'Employer',
    description: 'Find candidates by demonstrated skills',
    icon: Briefcase,
  },
];

export default function RegisterPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // An invitation links here with ?role=EMPLOYER. The choice stays the visitor's.
  const [form, setForm] = useState(() => ({
    fullName: '',
    email: '',
    password: '',
    role: params.get('role') === 'EMPLOYER' ? 'EMPLOYER' : 'STUDENT',
  }));
  const [errors, setErrors] = useState({});
  const [submit, { submitting, error }] = useSubmit(authApi.register);

  const update = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  async function onSubmit(e) {
    e.preventDefault();
    const found = compact({
      fullName: validateFullName(form.fullName),
      email: validateEmail(form.email),
      password: validateNewPassword(form.password),
    });
    setErrors(found);
    if (Object.keys(found).length) return;

    const email = form.email.trim();
    const res = await submit({ ...form, email, fullName: form.fullName.trim() });
    if (res.ok) return navigate('/check-email', { state: { email } });
    if (res.error.code === 'WEAK_PASSWORD') setErrors({ password: res.error.message });
    else setErrors(fieldErrors(res.error));
  }

  const showFormError =
    error && error.code !== 'WEAK_PASSWORD' && error.code !== 'VALIDATION_ERROR';

  return (
    <AuthCard
      title="Create your account"
      description="Show what you can actually do — or find people who can."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="text-accent hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <Form onSubmit={onSubmit} className="space-y-4">
        {showFormError && (
          <Alert tone="error" title="Couldn't create your account">
            {errorMessage(error)}
          </Alert>
        )}

        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">I am joining as</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {ROLE_OPTIONS.map(({ value, label, description, icon: Icon }) => (
              <label
                key={value}
                className={`flex cursor-pointer gap-3 rounded-md border p-3 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${form.role === value ? 'border-accent bg-accent/10' : 'border-line hover:bg-elevated'}`}
              >
                <input
                  type="radio"
                  name="role"
                  value={value}
                  checked={form.role === value}
                  onChange={update('role')}
                  className="sr-only"
                />
                <Icon className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
                <span>
                  <span className="block font-medium">{label}</span>
                  <span className="block text-xs text-muted">{description}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <TextField
          id="fullName"
          label="Full name"
          autoComplete="name"
          value={form.fullName}
          onChange={update('fullName')}
          error={errors.fullName}
        />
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
          autoComplete="new-password"
          hint={`At least ${PASSWORD_MIN} characters. Passphrases welcome — no special characters required.`}
          value={form.password}
          onChange={update('password')}
          error={errors.password}
        />
        <Button type="submit" loading={submitting} className="w-full">
          Create account
        </Button>
      </Form>
    </AuthCard>
  );
}
