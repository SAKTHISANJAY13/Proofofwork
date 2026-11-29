import { Link } from 'react-router';
import { Code, History, ShieldCheck, UserRound } from 'lucide-react';
import ErrorState from '../../../components/ErrorState.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useAuth } from '../../auth/useAuth.js';
import { studentsApi } from '../api.js';
import CompletionCard from '../components/CompletionCard.jsx';

function Home() {
  const { user } = useAuth();
  const { data: profile, error, loading, reload } = useResource(studentsApi.getProfile);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <p className="text-sm text-muted">Signed in as {user.fullName}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Student workspace</h1>
      </header>

      {!profile && loading && <Spinner label="Loading your profile…" />}
      {!profile && error && (
        <ErrorState title="Couldn't load your profile" error={error} onRetry={reload} />
      )}
      {profile && (
        <CompletionCard completion={profile.completion}>
          <Link
            to="/student/profile"
            className="mt-5 inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-sm font-medium text-canvas hover:brightness-110"
          >
            <UserRound className="size-4" aria-hidden="true" />
            {profile.completion.percent === 100 ? 'View your profile' : 'Complete your profile'}
          </Link>
        </CompletionCard>
      )}

      <p className="text-sm text-muted">
        You can submit solutions to the coding challenges now. Evaluation and your skill evidence
        will arrive in a later release.
      </p>
      <div className="flex flex-wrap gap-x-6 gap-y-3">
        <Link
          to="/challenges"
          className="inline-flex items-center gap-2 text-sm text-accent hover:underline"
        >
          <Code className="size-4" aria-hidden="true" /> Browse challenges
        </Link>
        <Link
          to="/submissions"
          className="inline-flex items-center gap-2 text-sm text-accent hover:underline"
        >
          <History className="size-4" aria-hidden="true" /> Your submissions
        </Link>
        <Link
          to="/settings/security"
          className="inline-flex items-center gap-2 text-sm text-accent hover:underline"
        >
          <ShieldCheck className="size-4" aria-hidden="true" /> Manage account security
        </Link>
      </div>
    </div>
  );
}

export default function StudentHomePage() {
  const { user } = useAuth();
  return <Home key={user.id} />;
}
