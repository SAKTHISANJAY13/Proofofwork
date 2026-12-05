import { Link, useLocation } from 'react-router';
import { MailCheck } from 'lucide-react';
import Alert from '../../../components/Alert.jsx';
import { useEmailUnavailable } from '../../../services/emailDelivery.js';
import { pendingInvite } from '../../invites/pendingInvite.js';
import AuthCard from '../AuthCard.jsx';

/**
 * Shown after registration no matter what happened server-side (Q1), so the page
 * never reveals whether an email address already has an account.
 */
export default function CheckEmailPage() {
  const email = useLocation().state?.email;
  if (useEmailUnavailable()) {
    // As generic as the page below: it must not say whether an account existed (Q1).
    return (
      <AuthCard
        title="Email can't be sent right now"
        footer={
          <Link to="/login" className="text-accent hover:underline">
            Go to sign in
          </Link>
        }
      >
        <Alert tone="warning">
          Your request was received, but email delivery is unavailable, so no verification email has
          been sent. Your address can't be verified until it is.
        </Alert>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Check your email"
      footer={
        <Link to="/login" className="text-accent hover:underline">
          Go to sign in
        </Link>
      }
    >
      <div className="space-y-3 text-sm text-muted">
        <MailCheck className="size-8 text-accent" aria-hidden="true" />
        <p>
          We've sent next steps to{' '}
          {email ? <strong className="break-all text-fg">{email}</strong> : 'your email address'}.
          Open the link in that email to continue. It expires in 24 hours.
        </p>
        <p>Didn't get it? Check your spam folder, or register again in a few minutes to resend.</p>
        {pendingInvite.get() && (
          <p className="text-fg">
            Joining an organization? After verifying and signing in, open your invitation link
            again.
          </p>
        )}
        {import.meta.env.DEV && (
          <p className="rounded-md border border-line bg-canvas px-3 py-2 text-xs">
            Development: emails are printed in the worker terminal (<code>npm run dev:worker</code>
            ).
          </p>
        )}
      </div>
    </AuthCard>
  );
}
