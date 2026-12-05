/** Class names shared by components and by links that must look like buttons. */
const BUTTON_BASE =
  'inline-flex items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 pointer-coarse:min-h-11';

const BUTTON_VARIANTS = {
  primary: 'bg-accent text-on-accent shadow-card hover:bg-accent/90',
  secondary: 'border border-line bg-surface text-fg shadow-card hover:bg-elevated',
  ghost: 'text-muted hover:bg-elevated hover:text-fg',
  danger: 'bg-danger text-on-accent shadow-card hover:bg-danger/90',
};

export const buttonClass = (variant = 'primary', extra = '') =>
  `${BUTTON_BASE} ${BUTTON_VARIANTS[variant]} ${extra}`.trim();

/** Inputs, selects and text areas. */
export const fieldClass = (error, extra = '') =>
  `block w-full rounded-md border bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted focus:outline-2 focus:outline-offset-0 focus:outline-accent disabled:bg-canvas pointer-coarse:min-h-11 [&[readonly]]:bg-canvas ${error ? 'border-danger' : 'border-control'} ${extra}`.trim();

/** A panel on the page background. */
export const CARD = 'rounded-lg border border-line bg-surface shadow-card';

/** Where a list would be, when there is nothing to list. */
export const EMPTY =
  'rounded-lg border border-dashed border-line bg-surface p-6 text-sm text-muted';
