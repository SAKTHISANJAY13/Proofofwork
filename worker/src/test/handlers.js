/**
 * Scripted stand-ins for the evaluation handler Phase 8 will provide, so coordination
 * can be tested. Tests only: runtime code never imports this folder
 * (noExecution.test.js), and none of these looks at source code.
 */

/** Records each call and does what the script says. */
export function scriptedHandler(script = async () => {}) {
  const calls = [];
  const handler = async (context) => {
    calls.push(context);
    return script(context, calls.length);
  };
  handler.calls = calls;
  return handler;
}

export const fails = () =>
  scriptedHandler(async () => {
    throw new Error('scripted infrastructure failure');
  });

/** Never settles on its own, and ignores the abort signal. */
export const hangs = () => scriptedHandler(() => new Promise(() => {}));
