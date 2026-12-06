/**
 * A hosted build must say code execution is off, or it fails (docs/hosted-demo.md §4.5).
 *
 * Without `VITE_CODE_EXECUTION=disabled` the submit form would be built in, and on a
 * host with no sandbox every submission would sit in the queue. Forgetting one
 * environment variable in a dashboard is easy; shipping the wrong page is not harmless,
 * so the build stops instead.
 *
 * "Hosted" means Vercel's own `VERCEL` variable is set, which it sets for every build it
 * runs and which nobody sets by accident on a laptop. Local development and a local
 * `npm run build` are unaffected. This runs in Node from vite.config.js, not in the
 * browser, and reads no secret.
 *
 * @param {Record<string, string | undefined>} env
 */
export function assertHostedBuildDisablesExecution(env) {
  if (!env.VERCEL) return;
  if (env.VITE_CODE_EXECUTION !== 'disabled') {
    throw new Error(
      'This build runs on Vercel but VITE_CODE_EXECUTION is not "disabled". ' +
        'Set VITE_CODE_EXECUTION=disabled in the Vercel project settings: hosted code ' +
        'execution is off (docs/hosted-demo.md §4.5). Nothing was built.',
    );
  }
}
