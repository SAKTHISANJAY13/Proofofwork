/**
 * Whether the sandbox can be used now. While it can't, no submission is claimed, so
 * an outage costs students nothing (P8-5).
 */
import { createLoop } from '../submissions/loop.js';

const CHECK_TIMEOUT_MS = 60_000;

/** Database trouble says nothing about the submission or the sandbox. */
const isDatabaseError = (err) => /^Mongo/.test(err?.name ?? '');

/**
 * @param {object} options
 * @param {{ check: Function, verify: Function }} options.executor
 * @param {object} [options.logger]
 * @param {number} [options.intervalMs] how often to try again while it is unusable
 */
export function createSandboxHealth({ executor, logger, intervalMs = 15_000 }) {
  let healthy = false;
  let reported = false;
  let probing = null;
  let listener = () => {};
  const stopped = new AbortController();

  function set(value) {
    if (value === healthy) return;
    healthy = value;
    listener(value);
  }

  async function runCheck() {
    try {
      const limit = AbortSignal.timeout(CHECK_TIMEOUT_MS);
      await executor.check({ signal: AbortSignal.any([limit, stopped.signal]) });
      if (!healthy) logger?.info('The sandbox is ready; evaluating submissions');
      reported = false;
      set(true);
    } catch (err) {
      if (stopped.signal.aborted) return false; // shutting down: nothing was learned
      // Sandbox errors carry fixed messages. Said once per outage.
      if (!reported) {
        logger?.warn(
          { err, reason: err.name === 'SandboxError' ? err.message : undefined },
          'The sandbox can’t be used; evaluation is paused',
        );
        reported = true;
      }
      set(false);
    }
    return healthy;
  }

  /** The full check, compiling and running included. Shared by concurrent callers. */
  const probe = () => (probing ??= runCheck().finally(() => (probing = null)));

  const loop = createLoop({
    task: async () => {
      if (!healthy) await probe();
    },
    intervalMs,
    onError: (err) => logger?.error({ err: err.name }, 'The sandbox check failed'),
  });

  return {
    probe,
    isHealthy: () => healthy,

    /** Cheap, before taking work: is the sandbox still there? */
    async ready() {
      if (!healthy) return false;
      try {
        await executor.verify({ signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
        return true;
      } catch (err) {
        logger?.warn({ err: err.name, code: err.code }, 'The sandbox stopped answering');
        set(false);
        return false;
      }
    },

    /**
     * Why did an evaluation fail? True only if the sandbox works now and the failure
     * wasn't the database's: then it may be the submission's doing and counts
     * towards giving up.
     */
    async assess(err) {
      if (isDatabaseError(err)) return false;
      return probe();
    },

    /** @param {(healthy: boolean) => void} onChange */
    start(onChange) {
      listener = onChange;
      loop.start();
    },

    /** Ends a check in progress: shutting down doesn't wait for it. */
    async stop() {
      listener = () => {};
      stopped.abort(new Error('SHUTDOWN'));
      await loop.stop();
    },
  };
}
