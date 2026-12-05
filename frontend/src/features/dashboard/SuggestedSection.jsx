import { Link } from 'react-router';
import Section from '../../components/Section.jsx';
import RecommendationList from '../insights/RecommendationList.jsx';
import ResourcePanel from './ResourcePanel.jsx';

export const MAX_SUGGESTIONS = 3;

/**
 * The first few of the server's rule-based suggestions. No AI text is shown here:
 * that stays on the guidance page, where it is labelled.
 */
export default function SuggestedSection({ insights }) {
  return (
    <Section
      title="Suggested challenges"
      description="Chosen by fixed rules from your results, not by AI."
    >
      <ResourcePanel
        resource={insights}
        loadingLabel="Loading suggestions…"
        errorTitle="Couldn't load suggestions"
      >
        {(data) => (
          <RecommendationList
            items={data.recommendations.slice(0, MAX_SUGGESTIONS)}
            empty="There are no challenges to suggest right now."
          />
        )}
      </ResourcePanel>
      <p className="mt-4">
        <Link to="/student/insights" className="text-sm text-accent hover:underline">
          Open skill guidance
        </Link>
      </p>
    </Section>
  );
}
