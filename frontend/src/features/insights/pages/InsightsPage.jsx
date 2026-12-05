import { Link } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Section from '../../../components/Section.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useAuth } from '../../auth/useAuth.js';
import ResourcePanel from '../../dashboard/ResourcePanel.jsx';
import AiGuidance from '../AiGuidance.jsx';
import { insightsApi } from '../api.js';
import RecommendationList from '../RecommendationList.jsx';
import SkillStanding from '../SkillStanding.jsx';

function Guidance() {
  const resource = useResource(insightsApi.overview);
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header>
        <p className="text-sm">
          <Link to="/student" className="text-accent hover:underline">
            Student workspace
          </Link>
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Skill guidance</h1>
        <p className="mt-1 text-sm text-muted">What your results show, and what to try next.</p>
      </header>
      <ResourcePanel
        resource={resource}
        loadingLabel="Loading your guidance…"
        errorTitle="Couldn't load your guidance"
      >
        {(data) => (
          <div className="space-y-6">
            {data.calculation.pending && (
              <Alert title="Your latest results are still being counted">
                What’s below may change shortly.
              </Alert>
            )}
            <SkillStanding skills={data.skills} />
            <Section title="Suggested challenges" description="Chosen by fixed rules, not by AI.">
              <RecommendationList
                items={data.recommendations}
                empty="There are no challenges to suggest right now."
              />
            </Section>
            <AiGuidance ai={data.ai} onGenerated={resource.setData} onChanged={resource.reload} />
          </div>
        )}
      </ResourcePanel>
    </div>
  );
}

/** Keyed by account, so one student's data is never shown to another. */
export default function InsightsPage() {
  const { user } = useAuth();
  return <Guidance key={user.id} />;
}
