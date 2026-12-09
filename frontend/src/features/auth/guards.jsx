import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router';
import Spinner from '../../components/Spinner.jsx';
import { isCodeExecutionDisabled } from '../../config/hosting.js';
import { useAuth } from './useAuth.js';
import { homePathFor, safeNextPath } from './routing.js';

/** On the hosted demo the check can wait for a sleeping server; say so. */
const SESSION_CHECK_LABEL = () =>
  isCodeExecutionDisabled()
    ? 'Checking your session… (the free demo server may be waking up)'
    : 'Checking your session…';

/**
 * Route guards decide what to SHOW. They are not security: every protected API
 * call is authorized by the server regardless of what the UI renders.
 */

/**
 * Signed-in users only. Where everyone else goes depends on why they're signed out:
 *   chose to sign out → /login · deleted their account → / ·
 *   session expired or never signed in → /login?next=<the page they wanted>
 */
export function RequireAuth() {
  const { status, notice } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <Spinner label={SESSION_CHECK_LABEL()} />;
  if (status !== 'authenticated') {
    if (notice === 'deleted') return <Navigate to="/" replace />;
    if (notice === 'signed-out') return <Navigate to="/login" replace />;
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  return <Outlet />;
}

/** Signed-in users with one of `roles`; others are sent to their own home. */
export function RequireRole({ roles }) {
  const { user } = useAuth();
  if (!roles.includes(user?.role)) return <Navigate to={homePathFor(user)} replace />;
  return <Outlet />;
}

/**
 * Pages for signed-out visitors (login, register). Signed-in users are sent to a safe
 * ?next, or to their home. This is the ONLY post-sign-in redirect, so the login page
 * and this guard can't race each other to different destinations.
 */
export function GuestOnly() {
  const { status, user } = useAuth();
  const [params] = useSearchParams();
  if (status === 'loading') return <Spinner label={SESSION_CHECK_LABEL()} />;
  if (status === 'authenticated') {
    return <Navigate to={safeNextPath(params.get('next')) ?? homePathFor(user)} replace />;
  }
  return <Outlet />;
}
