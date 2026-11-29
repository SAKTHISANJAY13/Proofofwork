import { SOURCE_BYTES_MAX, sourceByteLength } from '../constants.js';

/**
 * A plain code box (P7-2). One component, so a richer editor can replace it. Tab moves
 * to the next control, as everywhere else. The browser is told not to complete,
 * correct or remember what is typed.
 */
export default function CodeEditor({ id, label, value, onChange, error, readOnly }) {
  const bytes = sourceByteLength(value);
  const over = bytes > SOURCE_BYTES_MAX;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-fg">
        {label}
      </label>
      <textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        readOnly={readOnly}
        rows={16}
        wrap="off"
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        translate="no"
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-info${error ? ` ${id}-error` : ''}`}
        className={`block min-h-48 w-full resize-y rounded-md border bg-canvas p-3 font-mono text-sm leading-relaxed text-fg [tab-size:4] focus:outline-2 focus:outline-offset-0 focus:outline-accent ${error ? 'border-danger' : 'border-line'}`}
      />
      {error && (
        <p id={`${id}-error`} className="text-xs text-danger">
          {error}
        </p>
      )}
      <div id={`${id}-info`} className="flex flex-wrap justify-between gap-x-3 text-xs text-muted">
        <p>Kept in this tab only until you submit it.</p>
        <p className={`tabular-nums ${over ? 'text-danger' : ''}`}>
          {bytes.toLocaleString('en-US')} of {SOURCE_BYTES_MAX.toLocaleString('en-US')} bytes
        </p>
      </div>
    </div>
  );
}
