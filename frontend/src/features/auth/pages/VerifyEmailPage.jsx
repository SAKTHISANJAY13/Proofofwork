import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { errorMessage } from '../../../services/errors.js';
import { authApi } from '../api.js';
import AuthCard from '../AuthCard.jsx';
import ResendVerificationButton from '../ResendVerificationButton.jsx';
import { homePathFor } from '../routing.js';
import { useAuth } from '../useAuth.js';
import { useHashToken } from '../useHashToken.js';

export default function VerifyEmailPage() {
  const token = useHashToken();
  const { status, user, refreshUser } = useAuth();
  const [state, setState] = useState(token ? { phase: 'verifying' } : { phase: 'invalid' });
  const started = useRef(false);

  const verify = useCallback(async () => {
    setState({ phase: 'verifying' });
    try {
      await authApi.verifyEmail(token);
      setState({ phase: 'success' });
      refreshUser();
    } catch (err) {
      setState(
        err.code === 'TOKEN_INVALID' ? { phase: 'invalid' } : { phase: 'error', error: err },
      );
    }
  }, [token, refreshUser]);

  // The token is single-use: make sure it is sent once, even when React StrictMode
  // runs effects twice in development.
  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    verify();
  }, [token, verify]);

  const signedIn = status === 'authenticated';

  if (state.phase === 'verifying') return <Spinner label="Verifying your email…" />;

  if (state.phase === 'success') {
    return (
      <AuthCard title="Email verified" description="Your email address is confirmed.">
        <Link
          to={signedIn ? homePathFor(user) : '/login'}
          className="inline-flex w-full items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-medium text-canvas hover:brightness-110"
        >
          {signedIn ? 'Continue' : 'Sign in'}
        </Link>
      </AuthCard>
    );
  }

  if (state.phase === 'error') {
    return (
      <AuthCard title="We couldn't verify your email">
        <div className="space-y-4">
          <Alert tone="error">{errorMessage(state.error)}</Alert>
          <Button onClick={verify} className="w-full">
            Try again
          </Button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="This link is invalid or has expired"
      description="Verification links work once and expire after 24 hours."
    >
      {signedIn && !user.emailVerified ? (
        <ResendVerificationButton className="w-full" />
      ) : (
        <Link to="/login" className="text-sm text-accent hover:underline">
          Sign in to request a new link
        </Link>
      )}
    </AuthCard>
  );
}
