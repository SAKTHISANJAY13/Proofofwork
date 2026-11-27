import { errorMessage } from '../services/errors.js';
import Alert from './Alert.jsx';
import Button from './Button.jsx';

/** A failed load: what went wrong, and a way to try again. */
export default function ErrorState({ title = "Couldn't load this", error, onRetry }) {
  return (
    <div className="space-y-3">
      <Alert tone="error" title={title}>
        {errorMessage(error)}
      </Alert>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}
