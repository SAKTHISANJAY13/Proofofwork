import { useResource } from '../../../hooks/useResource.js';
import { formatDate } from '../../../utils/formatDate.js';
import { useAuth } from '../../auth/useAuth.js';
import NextStepsSection from '../../dashboard/NextStepsSection.jsx';
import OverviewSection from '../../dashboard/OverviewSection.jsx';
import ProfileStatusSection from '../../dashboard/ProfileStatusSection.jsx';
import RecentSubmissionsSection from '../../dashboard/RecentSubmissionsSection.jsx';
import SkillEvidenceSection from '../../dashboard/SkillEvidenceSection.jsx';
import SuggestedSection from '../../dashboard/SuggestedSection.jsx';
import { evidenceApi } from '../../evidence/api.js';
import { insightsApi } from '../../insights/api.js';
import { submissionsApi } from '../../submissions/api.js';
import { studentsApi } from '../api.js';

const RECENT = 5;
const loadRecent = (options) => submissionsApi.list({ limit: RECENT }, options);

/**
 * The student dashboard. Four independent requests for the signed-in student's own
 * data; no id is ever sent.
 */
function Dashboard() {
  const { user } = useAuth();
  const profile = useResource(studentsApi.getProfile);
  const evidence = useResource(evidenceApi.summary);
  const submissions = useResource(loadRecent);
  const insights = useResource(insightsApi.overview);
  const latest = submissions.data?.items[0];

  // A finished submission also changes the evidence, and what is suggested.
  function refreshResults() {
    submissions.reload();
    evidence.reload();
    insights.reload();
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header>
        <p className="text-sm break-words text-muted">Welcome, {user.fullName}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Student workspace</h1>
        {/* The line keeps its height while empty, so the page doesn't move when it fills. */}
        <p className="mt-1 min-h-5 text-sm text-muted">
          {latest && `Last submission ${formatDate(latest.createdAt)}`}
        </p>
      </header>

      <OverviewSection profile={profile} evidence={evidence} />
      <div className="grid gap-6 xl:grid-cols-3">
        <div className="min-w-0 space-y-6 xl:col-span-2">
          <NextStepsSection profile={profile} evidence={evidence} submissions={submissions} />
          <SkillEvidenceSection evidence={evidence} />
          <RecentSubmissionsSection submissions={submissions} onRefresh={refreshResults} />
          <SuggestedSection insights={insights} />
        </div>
        <div className="min-w-0 space-y-6">
          <ProfileStatusSection profile={profile} />
        </div>
      </div>
    </div>
  );
}

/** Keyed by account, so one student's data is never shown to another. */
export default function StudentHomePage() {
  const { user } = useAuth();
  return <Dashboard key={user.id} />;
}
