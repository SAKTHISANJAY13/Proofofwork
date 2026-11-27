/**
 * Labelled input with hint and error text wired up for screen readers
 * (aria-invalid + aria-describedby). Every form field in the app uses this.
 */
export default function TextField({
  id,
  label,
  hint,
  error,
  type = 'text',
  trailing,
  ...inputProps
}) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [error ? errorId : hintId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-fg">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={type}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`block w-full rounded-md border bg-canvas px-3 py-2 text-sm text-fg placeholder:text-muted/60 focus:outline-2 focus:outline-offset-0 focus:outline-accent ${error ? 'border-danger' : 'border-line'} ${trailing ? 'pr-10' : ''}`}
          {...inputProps}
        />
        {trailing && (
          <div className="absolute inset-y-0 right-0 flex items-center pr-2">{trailing}</div>
        )}
      </div>
      {error ? (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      ) : (
        hint && (
          <p id={hintId} className="text-xs text-muted">
            {hint}
          </p>
        )
      )}
    </div>
  );
}
