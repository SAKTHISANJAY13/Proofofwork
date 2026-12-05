import { useEffect, useRef, useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation } from 'react-router';
import Alert from '../../components/Alert.jsx';
import ErrorState from '../../components/ErrorState.jsx';
import OrgStatusBadge from '../../components/OrgStatusBadge.jsx';
import Spinner from '../../components/Spinner.jsx';
import { useResource } from '../../hooks/useResource.js';
import { errorMessage } from '../../services/errors.js';
import { useAuth } from '../auth/useAuth.js';
import { organizationsApi } from './api.js';
import { ROLE_LABELS } from './roles.js';

const TABS = [
  { to: '/employer', label: 'Overview', end: true },
  { to: '/employer/organization', label: 'Details', end: true },
  { to: '/employer/organization/members', label: 'Members' },
];
/** Offered once the organization is approved; the server enforces it. */
const CANDIDATE_TABS = [
  { to: '/employer/candidates', label: 'Candidates' },
  { to: '/employer/shortlist', label: 'Shortlist' },
];

/**
 * The frame around every employer page. It owns the one copy of "my organization and
 * my role", which the pages read from the outlet context:
 *   { membership, setMembership, reload, lostAccess }
 * membership is null when the employer has no organization.
 */
function Organization() {
  const { user } = useAuth();
  const { pathname, state } = useLocation();
  const {
    data: membership,
    error,
    loading,
    reload,
    setData,
  } = useResource(organizationsApi.getMine);

  // Status and role can change elsewhere (a review, another owner), so re-read them
  // when moving between pages. After leaving, don't show the old one meanwhile.
  const shownPath = useRef(pathname);
  const left = Boolean(state?.left);
  useEffect(() => {
    if (shownPath.current === pathname) return;
    shownPath.current = pathname;
    if (left) setData(null);
    reload();
  }, [pathname, left, reload, setData]);

  // Whether this person was a member while the page has been open, so that losing the
  // organization is explained rather than silently showing the "create" form.
  const [wasMember, setWasMember] = useState(false);
  if (membership && !wasMember) setWasMember(true);

  if (membership === undefined) {
    return (
      <div className="mx-auto max-w-4xl space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">Employer workspace</h1>
        {loading ? (
          <Spinner label="Loading your organization…" />
        ) : (
          <ErrorState title="Couldn't load your organization" error={error} onRetry={reload} />
        )}
      </div>
    );
  }

  // Only the overview makes sense without an organization.
  if (!membership && pathname.replace(/\/$/, '') !== '/employer') {
    return <Navigate to="/employer" replace state={{ noOrganization: true }} />;
  }

  // Candidate pages hold filters, evidence and side-by-side columns: they get the width.
  const wide = /^\/employer\/(candidates|shortlist)(\/|$)/.test(pathname);
  return (
    <div className={`mx-auto space-y-6 ${wide ? 'max-w-6xl' : 'max-w-4xl'}`}>
      <header className="space-y-1">
        <p className="text-sm text-muted">Employer workspace · {user.fullName}</p>
        <h1 className="text-2xl font-semibold tracking-tight break-words">
          {membership ? membership.organization.name : 'Set up your organization'}
        </h1>
        {membership && (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <OrgStatusBadge status={membership.organization.status} />
            <span className="text-xs text-muted">
              Your role: {ROLE_LABELS[membership.role] ?? membership.role}
            </span>
          </p>
        )}
      </header>

      {membership && (
        <nav aria-label="Organization" className="overflow-x-auto border-b border-line">
          <ul className="flex whitespace-nowrap sm:gap-x-1">
            {(membership.organization.status === 'ACTIVE'
              ? [...TABS, ...CANDIDATE_TABS]
              : TABS
            ).map((tab) => (
              <li key={tab.to} className="flex-auto text-center sm:flex-none">
                <NavLink
                  to={tab.to}
                  end={tab.end}
                  className={({ isActive }) =>
                    `block border-b-2 px-1 py-2.5 text-sm focus-visible:-outline-offset-2 sm:px-3 pointer-coarse:min-h-11 ${isActive ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'}`
                  }
                >
                  {tab.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      )}

      {error && (
        <Alert tone="warning" title="Showing the last loaded information">
          {errorMessage(error)}
        </Alert>
      )}

      <Outlet
        context={{
          membership,
          setMembership: setData,
          reload,
          lostAccess: !membership && wasMember,
        }}
      />
    </div>
  );
}

/** Keyed by account, so one person's organization is never shown to another. */
export default function OrganizationLayout() {
  const { user } = useAuth();
  return <Organization key={user.id} />;
}
