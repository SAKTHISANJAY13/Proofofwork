import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';

const TONES = {
  info: { icon: Info, className: 'border-line bg-surface text-fg', iconClass: 'text-accent' },
  success: {
    icon: CircleCheck,
    className: 'border-success/40 bg-success/10 text-fg',
    iconClass: 'text-success',
  },
  warning: {
    icon: TriangleAlert,
    className: 'border-warning/40 bg-warning/10 text-fg',
    iconClass: 'text-warning',
  },
  error: {
    icon: CircleAlert,
    className: 'border-danger/40 bg-danger/10 text-fg',
    iconClass: 'text-danger',
  },
};

/** Inline message. Errors are announced immediately (role="alert"); others politely. */
export default function Alert({ tone = 'info', title, children, onDismiss, className = '' }) {
  const { icon: Icon, className: toneClass, iconClass } = TONES[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex gap-3 rounded-md border px-3 py-2.5 text-sm ${toneClass} ${className}`}
    >
      <Icon className={`mt-0.5 size-4 shrink-0 ${iconClass}`} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-0.5 break-words">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className="text-muted">{children}</div>}
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="self-start rounded p-1 text-muted hover:text-fg pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          aria-label="Dismiss"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
