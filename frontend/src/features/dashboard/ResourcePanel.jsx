import Alert from '../../components/Alert.jsx';
import Button from '../../components/Button.jsx';
import ErrorState from '../../components/ErrorState.jsx';
import Skeleton from '../../components/Skeleton.jsx';
import { errorMessage } from '../../services/errors.js';

/**
 * One request's loading, error and stale states, so each part of the dashboard fails
 * and retries on its own. `children` receives the loaded data.
 */
export default function ResourcePanel({ resource, loadingLabel, errorTitle, children }) {
  const { data, error, loading, reload } = resource;
  if (!data) {
    return loading ? (
      <Skeleton label={loadingLabel} />
    ) : (
      <ErrorState title={errorTitle} error={error} onRetry={reload} />
    );
  }
  return (
    <div className="space-y-4">
      {error && (
        <Alert tone="warning" title="Showing what was loaded last">
          <span className="flex flex-wrap items-center justify-between gap-3">
            {errorMessage(error)}
            <Button variant="secondary" onClick={reload}>
              Try again
            </Button>
          </span>
        </Alert>
      )}
      {children(data)}
    </div>
  );
}
