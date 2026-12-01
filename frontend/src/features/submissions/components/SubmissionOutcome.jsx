import SubmissionStateBadge from '../../../components/SubmissionStateBadge.jsx';
import VerdictBadge from '../../../components/VerdictBadge.jsx';

/** The verdict once there is one; until then, where the submission is. */
export default function SubmissionOutcome({ submission }) {
  return submission.state === 'COMPLETED' && submission.verdict ? (
    <VerdictBadge verdict={submission.verdict} />
  ) : (
    <SubmissionStateBadge state={submission.state} />
  );
}
