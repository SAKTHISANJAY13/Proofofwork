import { Suspense } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import {
  Building2,
  ClipboardCheck,
  Code,
  History,
  LogOut,
  Search,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import Alert from '../components/Alert.jsx';
import Button from '../components/Button.jsx';
import Spinner from '../components/Spinner.jsx';
import ResendVerificationButton from '../features/auth/ResendVerificationButton.jsx';
import { homePathFor } from '../features/auth/routing.js';
import { useAuth } from '../features/auth/useAuth.js';
import { draftStore } from '../features/submissions/draftStore.js';
import { confirmDiscard } from '../hooks/useUnsavedChanges.js';
import { errorMessage } from '../services/errors.js';

const ROLE_LABEL = { STUDENT: 'Student', EMPLOYER: 'Employer', ADMIN: 'Admin' };

const NOTICES = {
  expired: {
    tone: 'warning',
    title: 'Your session has ended',
    text: 'Please sign in again to continue.',
  },
  deleted: {
    tone: 'success',
    title: 'Your account has been deleted',
    text: 'Your personal data and submissions have been removed.',
  },
};

/** The extra header links each role gets. */
const ROLE_LINKS = {
  STUDENT: [
    { to: '/challenges', label: 'Challenges', icon: Code },
    { to: '/submissions', label: 'Submissions', icon: History },
    { to: '/student/profile', label: 'Profile', icon: UserRound },
  ],
  EMPLOYER: [
    { to: '/employer/candidates', label: 'Candidates', icon: Search },
    { to: '/employer/organization', label: 'Organization', icon: Building2 },
  ],
  ADMIN: [
    { to: '/admin/challenges', label: 'Challenges', icon: Code },
    { to: '/admin/organizations', label: 'Review', icon: ClipboardCheck },
  ],
};

const UNVERIFIED_TEXT = {
  EMPLOYER: 'Verify your email address to create or join an organization.',
  default: 'Verify your email address to submit solutions and search candidates.',
};

/** Icon-only on small screens: the label stays available to screen readers. */
function MenuLink({ to, label, icon: Icon }) {
  return (
    <NavLink
      to={to}
      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-muted hover:bg-elevated hover:text-fg"
    >
      <Icon className="size-4" aria-hidden="true" />
      <span className="sr-only sm:not-sr-only">{label}</span>
    </NavLink>
  );
}

function UserMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const onLogout = async () => {
    if (!confirmDiscard() || !draftStore.confirmDiscard()) return;
    await logout().catch(() => {});
    navigate('/login', { replace: true });
  };
  return (
    <nav aria-label="Account" className="flex items-center gap-0 sm:gap-2">
      <NavLink
        to={homePathFor(user)}
        className="rounded-md px-2 py-1.5 text-sm text-muted hover:bg-elevated hover:text-fg"
      >
        Home
      </NavLink>
      {ROLE_LINKS[user.role]?.map((link) => (
        <MenuLink key={link.to} {...link} />
      ))}
      <MenuLink to="/settings/security" label="Security" icon={ShieldCheck} />
      <span className="mx-1 hidden text-sm text-muted md:inline" data-testid="signed-in-as">
        {user.fullName} · {ROLE_LABEL[user.role]}
      </span>
      <Button variant="ghost" onClick={onLogout} className="px-2 py-1.5 max-sm:px-2">
        <LogOut className="size-4" aria-hidden="true" />
        <span className="sr-only sm:not-sr-only">Sign out</span>
      </Button>
    </nav>
  );
}

function GuestMenu() {
  return (
    <nav aria-label="Account" className="flex items-center gap-2">
      <Link
        to="/login"
        className="rounded-md px-3 py-1.5 text-sm text-muted hover:bg-elevated hover:text-fg"
      >
        Sign in
      </Link>
      <Link
        to="/register"
        className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-canvas hover:brightness-110"
      >
        Create account
      </Link>
    </nav>
  );
}

/** Application shell: header, global notices and the unverified-email banner. */
export default function AppLayout() {
  const { status, user, notice, clearNotice, bootError, refreshUser } = useAuth();
  const activeNotice = NOTICES[notice];

  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-line">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-4 sm:gap-4 sm:px-6">
          <Link
            to={user ? homePathFor(user) : '/'}
            className="flex items-center gap-2 font-semibold tracking-tight"
          >
            <ShieldCheck className="size-5 text-accent" aria-hidden="true" />
            ProofWork
          </Link>
          {status === 'authenticated' ? (
            <UserMenu />
          ) : status === 'anonymous' ? (
            <GuestMenu />
          ) : null}
        </div>
      </header>

      {status === 'authenticated' && !user.emailVerified && (
        <div className="border-b border-warning/30 bg-warning/10">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-2 text-sm sm:px-6">
            <span>{UNVERIFIED_TEXT[user.role] ?? UNVERIFIED_TEXT.default}</span>
            <ResendVerificationButton variant="ghost" className="px-2 py-1" />
          </div>
        </div>
      )}

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 py-10 sm:px-6">
        {activeNotice && (
          <Alert
            tone={activeNotice.tone}
            title={activeNotice.title}
            onDismiss={clearNotice}
            className="mx-auto max-w-md"
          >
            {activeNotice.text}
          </Alert>
        )}
        {bootError && (
          <Alert tone="error" title="ProofWork is unreachable" className="mx-auto max-w-md">
            {errorMessage(bootError)}{' '}
            <button
              type="button"
              onClick={refreshUser}
              className="text-accent underline-offset-2 hover:underline"
            >
              Retry
            </button>
          </Alert>
        )}
        {/* Some pages are downloaded when first opened (router.jsx). */}
        <Suspense fallback={<Spinner label="Loading the page…" />}>
          <Outlet />
        </Suspense>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto max-w-6xl px-4 py-4 text-sm text-muted sm:px-6">
          ProofWork — evidence-based skill verification
        </div>
      </footer>
    </div>
  );
}
