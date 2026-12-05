import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDate } from '../../../utils/formatDate.js';
import AuthCard from '../../auth/AuthCard.jsx';
import ResendVerificationButton from '../../auth/ResendVerificationButton.jsx';
import { homePathFor } from '../../auth/routing.js';
import { useAuth } from '../../auth/useAuth.js';
import { ROLE_LABELS } from '../../organizations/roles.js';
import { invitesApi } from '../api.js';
import { useInviteToken } from '../useInviteToken.js';
import { buttonClass } from '../../../components/styles.js';

const primaryLink = buttonClass();
const secondaryLink =
  'inline-flex items-center justify-center rounded-md border border-line bg-surface px-4 py-2 text-sm font-medium text-fg hover:bg-elevated';

function Invalid({ focusTitle }) {
  return (
    <AuthCard title="This invitation can't be used" focusTitle={focusTitle}>
      <div className="space-y-4 text-sm text-muted">
        <p>
          The link isn't valid. It may have expired, been cancelled or already been used. Ask an
          owner of the organization to send you a new one.
        </p>
        <Link to="/" className={secondaryLink}>
          Go to ProofWork
        </Link>
      </div>
    </AuthCard>
  );
}

function NoLink() {
  return (
    <AuthCard title="Open your invitation link">
      <p className="text-sm text-muted">
        Open the link in your invitation email to continue. For your security ProofWork doesn't
        store the link, so it's needed again after reloading or leaving the site.
      </p>
    </AuthCard>
  );
}

function SwitchAccount({ label = 'Sign out and switch account' }) {
  const { logout } = useAuth();
  const [signOut, { submitting }] = useSubmit(logout);
  return (
    <Button variant="secondary" loading={submitting} onClick={() => signOut()}>
      {label}
    </Button>
  );
}

function SignedOut() {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        Sign in with the invited employer account, or create one with that email address.
      </p>
      <div className="flex flex-wrap gap-2">
        <Link to="/login?next=%2Finvite" className={primaryLink}>
          Sign in
        </Link>
        <Link to="/register?role=EMPLOYER" className={secondaryLink}>
          Create an employer account
        </Link>
      </div>
      <p className="text-xs text-muted">
        New here? After verifying your email, open this invitation link again.
      </p>
    </div>
  );
}

function Unverified() {
  const { refreshUser } = useAuth();
  return (
    <div className="space-y-3">
      <Alert tone="warning" title="Verify your email first">
        Verify the address of this account, then accept the invitation. If verifying reloads
        ProofWork, open the invitation link again.
      </Alert>
      <div className="flex flex-wrap gap-2">
        <ResendVerificationButton />
        <Button variant="ghost" onClick={refreshUser}>
          I've verified my email
        </Button>
      </div>
    </div>
  );
}

/** The signed-in employer accepts, or learns why they can't. */
function Accept({ token, preview, onJoined, onInvalid }) {
  const { user } = useAuth();
  const [accept, { submitting, error }] = useSubmit(invitesApi.accept);

  async function onClick() {
    const res = await accept(token);
    if (res.ok) return onJoined(res.result);
    if (res.error.code === 'TOKEN_INVALID') onInvalid();
  }

  const code = error?.code;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        Signed in as <strong className="break-all text-fg">{user.email}</strong>
      </p>
      {code === 'INVITE_EMAIL_MISMATCH' && (
        <Alert tone="error" title="This invitation is for a different address">
          It was sent to {preview.emailHint}. Sign in with that account to accept it.
        </Alert>
      )}
      {code === 'ALREADY_MEMBER' && (
        <Alert tone="error" title="You already belong to an organization">
          An account can belong to one organization.{' '}
          <Link to="/employer" className="text-accent hover:underline">
            See your organization
          </Link>
          . To accept this invitation, leave it first and then open the link again.
        </Alert>
      )}
      {error && !['INVITE_EMAIL_MISMATCH', 'ALREADY_MEMBER', 'TOKEN_INVALID'].includes(code) && (
        <Alert tone="error" title="Couldn't accept the invitation">
          {errorMessage(error)}
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button loading={submitting} onClick={onClick}>
          Accept invitation
        </Button>
        <SwitchAccount />
      </div>
    </div>
  );
}

function Invitation({ token, forget }) {
  const { status, user } = useAuth();
  const load = useCallback(({ signal }) => invitesApi.preview(token, { signal }), [token]);
  const { data: preview, error, loading, reload } = useResource(load);
  const [joined, setJoined] = useState(null);
  const [refused, setRefused] = useState(false);

  const invalid = refused || error?.code === 'TOKEN_INVALID';
  useEffect(() => {
    if (invalid) forget();
  }, [invalid, forget]);

  if (joined) {
    return (
      <AuthCard title={`You've joined ${joined.organization.name}`} focusTitle>
        <div className="space-y-4">
          <Alert tone="success">Your role is {ROLE_LABELS[joined.role] ?? joined.role}.</Alert>
          <Link to="/employer" className={primaryLink}>
            Go to your organization
          </Link>
        </div>
      </AuthCard>
    );
  }
  if (invalid) return <Invalid focusTitle={refused} />;
  if (status === 'loading' || (!preview && loading)) {
    return <Spinner label="Checking your invitation…" />;
  }
  if (!preview) {
    return (
      <div className="mx-auto w-full max-w-md">
        <ErrorState title="Couldn't check the invitation" error={error} onRetry={reload} />
      </div>
    );
  }

  return (
    <AuthCard title={`Join ${preview.organizationName}`}>
      <div className="space-y-5">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted">Role</dt>
          <dd>{ROLE_LABELS[preview.role] ?? preview.role}</dd>
          <dt className="text-muted">Invited address</dt>
          <dd className="break-all">{preview.emailHint}</dd>
          <dt className="text-muted">Expires</dt>
          <dd>{formatDate(preview.expiresAt)}</dd>
        </dl>

        {status !== 'authenticated' ? (
          <SignedOut />
        ) : user.role !== 'EMPLOYER' ? (
          <div className="space-y-3">
            <Alert tone="warning" title="Employer accounts only">
              You're signed in with a {user.role === 'STUDENT' ? 'student' : 'non-employer'}{' '}
              account. Use an employer account with the invited address.
            </Alert>
            <div className="flex flex-wrap gap-2">
              <SwitchAccount />
              <Link to={homePathFor(user)} className={secondaryLink}>
                Back to your workspace
              </Link>
            </div>
          </div>
        ) : !user.emailVerified ? (
          <Unverified />
        ) : (
          <Accept
            key={user.id}
            token={token}
            preview={preview}
            onJoined={(result) => {
              forget();
              setJoined(result);
            }}
            onInvalid={() => setRefused(true)}
          />
        )}
      </div>
    </AuthCard>
  );
}

/** /invite: reachable signed out or in. */
export default function InvitePage() {
  const { token, malformed, forget } = useInviteToken();
  if (malformed) return <Invalid />;
  if (!token) return <NoLink />;
  return <Invitation key={token} token={token} forget={forget} />;
}
