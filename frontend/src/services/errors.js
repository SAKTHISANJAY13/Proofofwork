/**
 * Turn an ApiError into text a person can act on. Used by every form, so error
 * wording is consistent across the app.
 */
export function errorMessage(err) {
  switch (err?.code) {
    case 'NETWORK_ERROR':
      return "Can't reach ProofWork. Check your connection and try again.";
    case 'RATE_LIMITED':
      return 'Too many attempts. Please wait a few minutes and try again.';
    case 'SERVICE_UNAVAILABLE':
      return 'ProofWork is temporarily unavailable. Please try again shortly.';
    case 'INTERNAL':
    case 'HTTP_ERROR':
      return `Something went wrong on our side. Please try again.${err.requestId ? ` (Reference: ${err.requestId})` : ''}`;
    default:
      return err?.message || 'Something went wrong. Please try again.';
  }
}

/** Server-side field errors from a VALIDATION_ERROR, keyed by field path. */
export function fieldErrors(err) {
  if (err?.code !== 'VALIDATION_ERROR' || !Array.isArray(err.details)) return {};
  return Object.fromEntries(err.details.map((d) => [d.path, d.message]));
}
