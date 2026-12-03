import { Link } from 'react-router';
import { ClipboardCheck, Code, Gauge, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../auth/useAuth.js';

const linkClass = 'inline-flex items-center gap-2 text-sm text-accent hover:underline';

/** The administrator's landing page: what can be managed today. */
export default function AdminHomePage() {
  const { user } = useAuth();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <p className="text-sm text-muted">Signed in as {user.fullName}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Admin workspace</h1>
      </header>
      <div className="rounded-lg border border-line bg-surface p-6">
        <p className="text-sm text-muted">
          Write and publish challenges, review new organizations, and suspend or reactivate approved
          ones. Other management tools are still being built.
        </p>
        <div className="mt-4 flex flex-wrap gap-x-6 gap-y-3">
          <Link to="/admin/challenges" className={linkClass}>
            <Code className="size-4" aria-hidden="true" /> Manage challenges
          </Link>
          <Link to="/admin/organizations" className={linkClass}>
            <ClipboardCheck className="size-4" aria-hidden="true" /> Review organizations
          </Link>
          <Link to="/admin/evidence" className={linkClass}>
            <Gauge className="size-4" aria-hidden="true" /> Skill evidence
          </Link>
          <Link to="/settings/security" className={linkClass}>
            <ShieldCheck className="size-4" aria-hidden="true" /> Manage account security
          </Link>
        </div>
      </div>
    </div>
  );
}
