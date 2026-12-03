import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';

/** Shown while a new result hasn't been counted yet. What is shown stays readable. */
export default function CalculationNotice({ calculation, onRefresh }) {
  if (!calculation?.pending) return null;
  return (
    <Alert tone={calculation.delayed ? 'warning' : 'info'}>
      <span className="flex flex-wrap items-center justify-between gap-3">
        {calculation.delayed
          ? 'Updating your evidence is taking longer than usual. Your results are safe.'
          : 'A new result is still being added to your evidence.'}
        <Button variant="secondary" onClick={onRefresh}>
          Refresh
        </Button>
      </span>
    </Alert>
  );
}
