import { useState } from 'react';
import Button from '../../components/Button.jsx';
import { useSubmit } from '../../hooks/useSubmit.js';
import { isEmailUnavailable } from '../../services/emailDelivery.js';
import { errorMessage } from '../../services/errors.js';
import { authApi } from './api.js';
import { useAuth } from './useAuth.js';

/** "Resend verification email" with its own sent/error feedback. Used in several places. */
export default function ResendVerificationButton({ variant = 'secondary', className = '' }) {
  const { refreshUser } = useAuth();
  const [sent, setSent] = useState(false);
  const [submit, { submitting, error }] = useSubmit(authApi.resendVerification);

  async function onClick() {
    const res = await submit();
    if (res.ok) setSent(true);
    else if (res.error.code === 'ALREADY_VERIFIED') refreshUser();
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <Button
        variant={variant}
        loading={submitting}
        disabled={sent}
        onClick={onClick}
        className={className}
      >
        {sent && !isEmailUnavailable() ? 'Email sent' : 'Resend verification email'}
      </Button>
      <span aria-live="polite" className="text-xs">
        {sent &&
          (isEmailUnavailable() ? (
            <span className="text-warning">Email delivery is unavailable: nothing was sent.</span>
          ) : (
            <span className="text-success">Check your inbox for a new link.</span>
          ))}
        {error && error.code !== 'ALREADY_VERIFIED' && (
          <span className="text-danger">{errorMessage(error)}</span>
        )}
      </span>
    </span>
  );
}
