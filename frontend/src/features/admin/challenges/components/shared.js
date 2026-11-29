import { errorMessage } from '../../../../services/errors.js';

/** A link that looks like a secondary button. */
export const linkButton =
  'inline-flex items-center justify-center gap-2 rounded-md border border-line bg-surface px-4 py-2 text-sm font-medium text-fg hover:bg-elevated';

/** How to describe a refused change. */
export function refusalNotice(error) {
  if (error.code === 'STALE_REVISION') {
    return {
      tone: 'warning',
      title: 'Nothing was changed',
      text: 'This challenge changed after you opened it. The latest is shown now: check it and try again.',
    };
  }
  return { tone: 'error', text: errorMessage(error) };
}
