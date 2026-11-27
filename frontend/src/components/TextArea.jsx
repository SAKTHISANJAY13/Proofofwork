/** Labelled multi-line input with hint, error and a live character count. */
export default function TextArea({ id, label, hint, error, maxLength, value = '', ...props }) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const countId = maxLength ? `${id}-count` : undefined;
  const describedBy = [errorId ?? hintId, countId].filter(Boolean).join(' ') || undefined;
  const over = maxLength && value.length > maxLength;

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-fg">
        {label}
      </label>
      <textarea
        id={id}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={`block min-h-28 w-full rounded-md border bg-canvas px-3 py-2 text-sm text-fg placeholder:text-muted/60 focus:outline-2 focus:outline-offset-0 focus:outline-accent ${error ? 'border-danger' : 'border-line'}`}
        {...props}
      />
      <div className="flex justify-between gap-3 text-xs">
        {error ? (
          <p id={errorId} className="text-danger">
            {error}
          </p>
        ) : (
          <p id={hintId} className="text-muted">
            {hint}
          </p>
        )}
        {maxLength && (
          <p
            id={countId}
            className={`shrink-0 tabular-nums ${over ? 'text-danger' : 'text-muted'}`}
          >
            {value.length} / {maxLength}
          </p>
        )}
      </div>
    </div>
  );
}
