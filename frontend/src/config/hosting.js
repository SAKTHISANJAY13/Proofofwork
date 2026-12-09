/**
 * Facts about where this build is hosted. Public by nature: every VITE_ variable is
 * embedded in the bundle (CLAUDE.md rule 8), so nothing here may be a secret.
 *
 * Code execution exists only in the local development sandbox (P8-1). A hosted build is
 * made with `VITE_CODE_EXECUTION=disabled`, and the submit panel then says so instead
 * of accepting code that nothing would ever grade. It is a message for people, not a
 * control: the server never runs code in the API process either way.
 *
 * Read on each call (not at import) so a test can set it with `vi.stubEnv`.
 */
export function isCodeExecutionDisabled() {
  return import.meta.env.VITE_CODE_EXECUTION === 'disabled';
}

/**
 * The hosted demo runs its API on a free tier that goes to sleep when idle; waking it
 * takes up to about a minute. The browser waits that long for a request there (still
 * below the 120 s the Vercel rewrite allows) instead of reporting "can't reach
 * ProofWork" to someone who only has to wait. Everywhere else, 15 s stays the limit.
 */
export function requestTimeoutMs() {
  return isCodeExecutionDisabled() ? 75_000 : 15_000;
}

/** A sentence for the sign-in page and the session check, shown only on the hosted demo. */
export const WAKE_NOTE =
  'This demo runs on free hosting. If it has been idle, the first request can take up to a minute while the server wakes up.';
