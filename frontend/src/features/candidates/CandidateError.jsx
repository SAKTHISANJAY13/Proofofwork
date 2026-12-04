import { Link } from 'react-router';
import ErrorState from '../../components/ErrorState.jsx';

/** Why candidate data couldn't be shown. */
export default function CandidateError({ title, error, onRetry, back = '/employer/candidates' }) {
  if (error?.code === 'ORG_NOT_ACTIVE' || error?.code === 'EMAIL_NOT_VERIFIED') {
    return (
      <p className="text-sm text-muted">
        {error.code === 'ORG_NOT_ACTIVE'
          ? 'Candidate discovery is open to approved organizations only.'
          : 'Verify your email address to search candidates.'}{' '}
        <Link to="/employer" className="text-accent hover:underline">
          See your organization
        </Link>
      </p>
    );
  }
  if (error?.code === 'NOT_FOUND') {
    return (
      <p className="text-sm text-muted">
        This candidate is not available.{' '}
        <Link to={back} className="text-accent hover:underline">
          Back to search
        </Link>
      </p>
    );
  }
  return <ErrorState title={title} error={error} onRetry={onRetry} />;
}
