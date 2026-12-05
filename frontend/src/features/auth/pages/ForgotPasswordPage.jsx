import { useState } from 'react';
import { Link } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import TextField from '../../../components/TextField.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { isEmailUnavailable } from '../../../services/emailDelivery.js';
import { errorMessage } from '../../../services/errors.js';
import { authApi } from '../api.js';
import AuthCard from '../AuthCard.jsx';
import { validateEmail } from '../validation.js';
import Form from '../../../components/Form.jsx';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState(null);
  const [sentTo, setSentTo] = useState(null);
  const [submit, { submitting, error }] = useSubmit(authApi.forgotPassword);

  async function onSubmit(e) {
    e.preventDefault();
    const problem = validateEmail(email);
    setFieldError(problem);
    if (problem) return;
    const res = await submit(email.trim());
    if (res.ok) setSentTo(email.trim());
  }

  const back = (
    <Link to="/login" className="text-accent hover:underline">
      Back to sign in
    </Link>
  );

  if (sentTo && isEmailUnavailable()) {
    return (
      <AuthCard title="Email can't be sent right now" footer={back} focusTitle>
        <Alert tone="warning">
          Email delivery is unavailable, so no reset link has been sent. Try again later.
        </Alert>
      </AuthCard>
    );
  }

  if (sentTo) {
    return (
      <AuthCard title="Check your email" footer={back} focusTitle>
        <p className="text-sm text-muted">
          If an account exists for <strong className="text-fg">{sentTo}</strong>, we've sent a link
          to reset the password. It expires in 30 minutes.
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Reset your password"
      description="We'll email you a link to choose a new password."
      footer={back}
    >
      <Form onSubmit={onSubmit} className="space-y-4">
        {error && <Alert tone="error">{errorMessage(error)}</Alert>}
        <TextField
          id="email"
          label="Email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={fieldError}
        />
        <Button type="submit" loading={submitting} className="w-full">
          Send reset link
        </Button>
      </Form>
    </AuthCard>
  );
}
