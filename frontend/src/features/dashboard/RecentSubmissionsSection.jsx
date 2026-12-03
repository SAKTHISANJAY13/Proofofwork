import { Link } from 'react-router';
import Button from '../../components/Button.jsx';
import Section from '../../components/Section.jsx';
import { formatDateTime } from '../../utils/formatDate.js';
import { LANGUAGE_LABELS } from '../challenges/constants.js';
import SubmissionOutcome from '../submissions/components/SubmissionOutcome.jsx';
import { ACTIVE_STATES } from '../submissions/constants.js';
import ResourcePanel from './ResourcePanel.jsx';

function Recent({ items, refreshing, onRefresh }) {
  if (items.length === 0) {
    return (
      <p className="text-sm text-muted">
        You haven’t submitted anything yet.{' '}
        <Link to="/challenges" className="text-accent hover:underline">
          Browse challenges
        </Link>
      </p>
    );
  }
  const unfinished = items.some((s) => ACTIVE_STATES.includes(s.state));
  return (
    <>
      <ul
        aria-label="Recent submissions"
        className="divide-y divide-line rounded-md border border-line"
      >
        {items.map((submission) => (
          <li key={submission.id}>
            <Link
              to={`/submissions/${submission.id}`}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2.5 hover:bg-elevated"
            >
              <span className="min-w-0">
                <span className="block text-sm font-medium break-words">
                  {submission.challenge.title ?? submission.challenge.slug}
                </span>
                <span className="block text-xs text-muted">
                  {LANGUAGE_LABELS[submission.language] ?? submission.language} ·{' '}
                  {formatDateTime(submission.createdAt)}
                </span>
              </span>
              <SubmissionOutcome submission={submission} />
            </Link>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link to="/submissions" className="text-sm text-accent hover:underline">
          All submissions
        </Link>
        {unfinished && (
          <Button variant="secondary" loading={refreshing} onClick={onRefresh}>
            Refresh results
          </Button>
        )}
      </div>
    </>
  );
}

export default function RecentSubmissionsSection({ submissions, onRefresh }) {
  return (
    <Section title="Recent submissions">
      <ResourcePanel
        resource={submissions}
        loadingLabel="Loading your recent submissions…"
        errorTitle="Couldn't load your recent submissions"
      >
        {(data) => (
          <Recent items={data.items} refreshing={submissions.loading} onRefresh={onRefresh} />
        )}
      </ResourcePanel>
    </Section>
  );
}
