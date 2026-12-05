import { useEffect, useRef } from 'react';

/**
 * Centered card used by every auth page, so they share one layout. `focusTitle` is for
 * a card that replaces a form: the pressed button is gone, so focus moves to the
 * heading that says what happened.
 */
export default function AuthCard({ title, description, children, footer, focusTitle = false }) {
  const heading = useRef(null);
  // Keyed on the title too: React reuses this card when one state replaces another.
  useEffect(() => {
    if (focusTitle) heading.current.focus();
  }, [focusTitle, title]);

  return (
    <div className="mx-auto w-full max-w-md">
      <div className="rounded-lg border border-line bg-surface p-6 shadow-card sm:p-8">
        <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold tracking-tight">
          {title}
        </h1>
        {description && <p className="mt-1.5 text-sm text-muted">{description}</p>}
        <div className="mt-6">{children}</div>
      </div>
      {footer && <div className="mt-4 text-center text-sm text-muted">{footer}</div>}
    </div>
  );
}
