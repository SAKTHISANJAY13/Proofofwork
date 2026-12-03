import { Link } from 'react-router';
import { Code, History, ShieldCheck, UserRound } from 'lucide-react';
import { useResource } from '../../../hooks/useResource.js';
import { formatDate } from '../../../utils/formatDate.js';
import { useAuth } from '../../auth/useAuth.js';
import NextStepsSection from '../../dashboard/NextStepsSection.jsx';
import OverviewSection from '../../dashboard/OverviewSection.jsx';
import ProfileStatusSection from '../../dashboard/ProfileStatusSection.jsx';
import RecentSubmissionsSection from '../../dashboard/RecentSubmissionsSection.jsx';
import SkillEvidenceSection from '../../dashboard/SkillEvidenceSection.jsx';
import { evidenceApi } from '../../evidence/api.js';
import { submissionsApi } from '../../submissions/api.js';
import { studentsApi } from '../api.js';

const RECENT = 5;
const loadRecent = (options) => submissionsApi.list({ limit: RECENT }, options);

const LINKS = [
  { to: '/challenges', label: 'Browse challenges', icon: Code },
  { to: '/submissions', label: 'Your submissions', icon: History },
  { to: '/student/profile', label: 'Your profile', icon: UserRound },
  { to: '/settings/security', label: 'Manage account security', icon: ShieldCheck },
];

/**
 * The student dashboard. Three independent requests for the signed-in student's own
 * data; no id is ever sent.
 */
function Dashboard() {
  const { user } = useAuth();
  const profile = useResource(studentsApi.getProfile);
  const evidence = useResource(evidenceApi.summary);
  const submissions = useResource(loadRecent);
  const latest = submissions.data?.items[0];

  // A finished submission also changes the evidence.
  function refreshResults() {
    submissions.reload();
    evidence.reload();
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <p className="text-sm break-words text-muted">Welcome, {user.fullName}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Student workspace</h1>
        {latest && (
          <p className="mt-1 text-sm text-muted">Last submission {formatDate(latest.createdAt)}</p>
        )}
      </header>

      <nav aria-label="Dashboard" className="flex flex-wrap gap-x-6 gap-y-3">
        {LINKS.map(({ to, label, icon: Icon }) => (
          <Link
            key={to}
            to={to}
            className="inline-flex items-center gap-2 text-sm text-accent hover:underline"
          >
            <Icon className="size-4" aria-hidden="true" /> {label}
          </Link>
        ))}
      </nav>

      <OverviewSection profile={profile} evidence={evidence} />
      <NextStepsSection profile={profile} evidence={evidence} submissions={submissions} />
      <SkillEvidenceSection evidence={evidence} />
      <RecentSubmissionsSection submissions={submissions} onRefresh={refreshResults} />
      <ProfileStatusSection profile={profile} />
    </div>
  );
}

/** Keyed by account, so one student's data is never shown to another. */
export default function StudentHomePage() {
  const { user } = useAuth();
  return <Dashboard key={user.id} />;
}
