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
