import { useId } from 'react';

/** A titled content panel: the standard building block of settings-style pages. */
export default function Section({ title, description, tone, actions, children }) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={`rounded-lg border bg-surface p-5 shadow-card sm:p-6 ${tone === 'danger' ? 'border-danger/40' : 'border-line'}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <h2 id={headingId} className="text-base font-semibold">
            {title}
          </h2>
          {description && <p className="mt-1 text-sm text-muted">{description}</p>}
        </div>
        {actions}
      </div>
      <div className="mt-5">{children}</div>
    </section>
  );
}
