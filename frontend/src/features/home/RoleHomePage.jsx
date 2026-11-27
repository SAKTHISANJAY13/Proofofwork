import { Link } from 'react-router';
import { ShieldCheck } from 'lucide-react';
import { useAuth } from '../auth/useAuth.js';

const COPY = {
  STUDENT: {
    title: 'Student workspace',
    text: 'Challenges, submissions and your skill evidence will appear here.',
  },
  EMPLOYER: {
    title: 'Employer workspace',
    text: 'Your organization and candidate discovery will appear here.',
  },
  ADMIN: { title: 'Admin workspace', text: 'Platform management tools will appear here.' },
};

/** Placeholder landing page per role, until the real dashboards are built. */
export default function RoleHomePage({ role }) {
  const { user } = useAuth();
  const copy = COPY[role];
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <p className="text-sm text-muted">Signed in as {user.fullName}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{copy.title}</h1>
      </header>
      <div className="rounded-lg border border-dashed border-line bg-surface p-6">
        <p className="text-sm text-muted">{copy.text} This area is still being built.</p>
        <Link
          to="/settings/security"
          className="mt-4 inline-flex items-center gap-2 text-sm text-accent hover:underline"
        >
          <ShieldCheck className="size-4" aria-hidden="true" /> Manage account security
        </Link>
      </div>
    </div>
  );
}
