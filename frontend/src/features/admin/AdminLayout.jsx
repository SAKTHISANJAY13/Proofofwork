import { Suspense } from 'react';
import { NavLink, Outlet } from 'react-router';
import Spinner from '../../components/Spinner.jsx';

const TABS = [
  { to: '/admin', label: 'Overview', end: true },
  { to: '/admin/users', label: 'Users' },
  { to: '/admin/organizations', label: 'Organizations' },
  { to: '/admin/challenges', label: 'Challenges' },
  { to: '/admin/skills', label: 'Skills' },
  { to: '/admin/evidence', label: 'Evidence' },
  { to: '/admin/operations', label: 'Operations' },
  { to: '/admin/audit', label: 'Audit' },
];

const tabClass = ({ isActive }) =>
  `block rounded-md px-3 py-1.5 text-sm ${isActive ? 'bg-elevated font-medium text-fg' : 'text-muted hover:bg-elevated hover:text-fg'}`;

/** The navigation shared by every administration page. Tabs wrap on small screens. */
export default function AdminLayout() {
  return (
    <div className="space-y-6">
      <nav aria-label="Administration" className="border-b border-line pb-3">
        <ul className="flex flex-wrap gap-1">
          {TABS.map(({ to, label, end }) => (
            <li key={to}>
              <NavLink to={to} end={end} className={tabClass}>
                {label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      {/* Keeps the tabs in place while a page downloads. */}
      <Suspense fallback={<Spinner label="Loading the page…" />}>
        <Outlet />
      </Suspense>
    </div>
  );
}
