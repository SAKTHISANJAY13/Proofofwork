/** Program text or test data, shown exactly as stored. */
export default function CodeBlock({ label, children }) {
  return (
    <figure className="min-w-0 space-y-1">
      <figcaption className="text-xs font-medium tracking-wide text-muted uppercase">
        {label}
      </figcaption>
      {children ? (
        // Scrollable, so reachable from the keyboard.
        <pre
          tabIndex={0}
          aria-label={label}
          className="max-h-72 overflow-auto rounded-md border border-line bg-canvas p-3 font-mono text-xs"
        >
          {children}
        </pre>
      ) : (
        <p className="rounded-md border border-line bg-canvas p-3 text-xs text-muted">(empty)</p>
      )}
    </figure>
  );
}
