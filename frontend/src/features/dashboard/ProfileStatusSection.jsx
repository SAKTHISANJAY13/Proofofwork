import { Link } from 'react-router';
import Section from '../../components/Section.jsx';
import CompletionCard from '../students/components/CompletionCard.jsx';
import { completionLink } from './completionLinks.js';
import ResourcePanel from './ResourcePanel.jsx';

/** What the server says about who can see the profile. Changed on the profile page. */
function Visibility({ visibility }) {
  const { discoverable, publicLink } = visibility;
  return (
    <Section title="Visibility">
      <dl className="space-y-4 text-sm">
        <div>
          <dt className="font-medium">Employer discovery: {discoverable ? 'on' : 'off'}</dt>
          <dd className="mt-1 text-muted">
            {discoverable
              ? 'Approved employers can find you through skills you have evidence for, and see your profile.'
              : 'Employers can’t find you.'}
          </dd>
        </div>
        <div>
          <dt className="font-medium">Public link: {publicLink.active ? 'active' : 'none'}</dt>
          <dd className="mt-1 text-muted">
            {publicLink.active
              ? 'Anyone with the link can see your public profile. The link was shown only when it was created.'
              : 'You haven’t created a link to share.'}
          </dd>
        </div>
      </dl>
      <p className="mt-4">
        <Link to="/student/profile#visibility" className="text-sm text-accent hover:underline">
          Manage visibility
        </Link>
      </p>
    </Section>
  );
}

export default function ProfileStatusSection({ profile }) {
  return (
    <ResourcePanel
      resource={profile}
      loadingLabel="Loading your profile…"
      errorTitle="Couldn't load your profile"
    >
      {(data) => (
        <div className="space-y-6">
          <CompletionCard completion={data.completion} itemHref={completionLink}>
            <Link
              to="/student/profile"
              className="mt-5 inline-block text-sm text-accent hover:underline"
            >
              {data.completion.percent === 100 ? 'View your profile' : 'Complete your profile'}
            </Link>
          </CompletionCard>
          <Visibility visibility={data.visibility} />
        </div>
      )}
    </ResourcePanel>
  );
}
