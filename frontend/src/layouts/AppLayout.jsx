import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useMatches, useNavigate } from 'react-router';
import { LogOut, Menu, ShieldCheck, X } from 'lucide-react';
import Alert from '../components/Alert.jsx';
import Avatar from '../components/Avatar.jsx';
import Button from '../components/Button.jsx';
import { useDocumentTitle } from '../hooks/useDocumentTitle.js';
import Spinner from '../components/Spinner.jsx';
import { buttonClass } from '../components/styles.js';
import ResendVerificationButton from '../features/auth/ResendVerificationButton.jsx';
import { homePathFor } from '../features/auth/routing.js';
import { useAuth } from '../features/auth/useAuth.js';
import { draftStore } from '../features/submissions/draftStore.js';
import { confirmDiscard } from '../hooks/useUnsavedChanges.js';
import { errorMessage } from '../services/errors.js';
import { navigationFor } from './navigation.js';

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

const UNVERIFIED_TEXT = {
  EMPLOYER: 'Verify your email address to create or join an organization.',
  default: 'Verify your email address to submit solutions.',
};

function Brand({ to }) {
  return (
    <Link
      to={to}
      className="flex items-center gap-2 font-semibold tracking-tight pointer-coarse:min-h-11"
    >
      <ShieldCheck className="size-5 text-accent" aria-hidden="true" />
      ProofWork
    </Link>
  );
}

const linkClass = ({ isActive }) =>
  `flex items-center gap-3 rounded-md px-3 py-2 text-sm pointer-coarse:min-h-11 ${isActive ? 'bg-accent/10 font-medium text-accent' : 'text-muted hover:bg-elevated hover:text-fg'}`;

function SignOut() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const onLogout = async () => {
    if (!confirmDiscard() || !draftStore.confirmDiscard()) return;
    await logout().catch(() => {});
    navigate('/login', { replace: true });
  };
  return (
    <Button variant="ghost" onClick={onLogout} className="w-full justify-start gap-3 px-3">
      <LogOut className="size-4" aria-hidden="true" />
      Sign out
    </Button>
  );
}

/**
 * The signed-in navigation: a fixed sidebar on wide screens, and below `lg` a bar with
 * a button that opens the same links in place. There is one copy of the links, so
 * screen readers never meet them twice.
 */
function Sidebar() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const [openAt, setOpenAt] = useState(null); // the path the menu was opened on
  const open = openAt === pathname;
  const toggle = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      setOpenAt(null);
      toggle.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <header className="border-b border-line bg-surface lg:sticky lg:top-0 lg:flex lg:h-screen lg:w-60 lg:shrink-0 lg:flex-col lg:border-r lg:border-b-0">
      <div className="flex h-14 items-center justify-between gap-3 px-4 lg:px-5">
        <Brand to={homePathFor(user)} />
        <button
          ref={toggle}
          type="button"
          aria-expanded={open}
          aria-controls="app-menu"
          aria-label="Menu"
          onClick={() => setOpenAt(open ? null : pathname)}
          className="rounded-md p-2 text-muted hover:bg-elevated hover:text-fg lg:hidden pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        >
          {open ? (
            <X className="size-5" aria-hidden="true" />
          ) : (
            <Menu className="size-5" aria-hidden="true" />
          )}
        </button>
      </div>
      <div
        id="app-menu"
        // A link to the page already shown closes the menu too.
        onClick={(event) => event.target.closest('a') && setOpenAt(null)}
        className={`${open ? 'block' : 'hidden'} border-t border-line px-3 py-3 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:border-t-0 lg:overflow-y-auto`}
      >
        {navigationFor(user).map((group, _, groups) => (
          <nav
            key={group.label}
            aria-label={group.label}
            // Below another group, the account group sits at the bottom of the sidebar.
            // Alone, only the name and Sign out do.
            className={
              group.label !== 'Account'
                ? 'mb-4'
                : groups.length > 1
                  ? 'lg:mt-auto'
                  : 'lg:flex lg:flex-1 lg:flex-col'
            }
          >
            {group.label !== 'Account' && (
              <p aria-hidden="true" className="px-3 pb-1 text-xs font-medium text-muted">
                {group.label}
              </p>
            )}
            <ul className="space-y-0.5">
              {group.links.map(({ to, label, icon: Icon, end }) => (
                <li key={to}>
                  <NavLink to={to} end={end} className={linkClass}>
                    <Icon className="size-4 shrink-0" aria-hidden="true" />
                    {label}
                  </NavLink>
                </li>
              ))}
            </ul>
            {group.label === 'Account' && (
              <div
                className={`mt-3 space-y-2 border-t border-line pt-3 ${groups.length > 1 ? '' : 'lg:mt-auto'}`}
              >
                <div className="flex items-center gap-3 px-3">
                  <Avatar name={user.fullName} className="size-8 text-xs" />
                  <span className="min-w-0 text-sm break-words" data-testid="signed-in-as">
                    {user.fullName} · {ROLE_LABEL[user.role]}
                  </span>
                </div>
                <SignOut />
              </div>
            )}
          </nav>
        ))}
      </div>
    </header>
  );
}

/** The header of pages seen signed out (or while the session is being checked). */
function GuestHeader({ signedOut }) {
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        <Brand to="/" />
        {signedOut && (
          <nav aria-label="Account" className="flex items-center gap-2">
            <Link to="/login" className={buttonClass('ghost')}>
              Sign in
            </Link>
            <Link to="/register" className={buttonClass()}>
              Create account
            </Link>
          </nav>
        )}
      </div>
    </header>
  );
}

/** Application shell: navigation, global notices and the unverified-email banner. */
export default function AppLayout() {
  const { status, user, notice, clearNotice, bootError, refreshUser } = useAuth();
  const activeNotice = NOTICES[notice];
  const signedIn = status === 'authenticated';
  const { pathname } = useLocation();
  const main = useRef(null);
  const shown = useRef(pathname);
  // The deepest matched route names the tab (app/router.jsx).
  useDocumentTitle(useMatches().findLast((match) => match.handle?.title)?.handle.title);

  // The link that was followed is often gone with its page, which leaves keyboard and
  // screen reader users at the top of the document. Put them at the new content.
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    if (document.activeElement === document.body) main.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <div className={`flex min-h-screen flex-col ${signedIn ? 'lg:flex-row' : ''}`}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:shadow-card"
      >
        Skip to content
      </a>
      {signedIn ? <Sidebar /> : <GuestHeader signedOut={status === 'anonymous'} />}

      <div className="flex min-w-0 flex-1 flex-col">
        {signedIn && !user.emailVerified && (
          <div className="border-b border-warning/30 bg-warning/10">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-2 text-sm sm:px-6">
              <span>{UNVERIFIED_TEXT[user.role] ?? UNVERIFIED_TEXT.default}</span>
              <ResendVerificationButton variant="ghost" className="px-2 py-1" />
            </div>
          </div>
        )}

        <main
          id="main"
          ref={main}
          tabIndex={-1}
          className="mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 py-6 focus:outline-none sm:px-6 sm:py-8"
        >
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
          <div className="mx-auto max-w-6xl px-4 py-4 text-xs text-muted sm:px-6">
            ProofWork — evidence-based skill verification
          </div>
        </footer>
      </div>
    </div>
  );
}
