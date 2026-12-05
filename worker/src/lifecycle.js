/**
 * Graceful shutdown coordinator.
 *
 * - Runs the cleanup tasks in order (for example: stop taking new jobs, wait for the
 *   current job, close connections).
 * - Runs only once, even if several signals arrive (e.g. Ctrl+C pressed twice).
 * - Forces exit if cleanup takes longer than timeoutMs, so a stuck task can never
 *   keep the process alive forever.
 *
 * `exit` is injectable so tests can observe exit codes without killing the test run.
 *
 * @param {object} opts
 * @param {import('pino').Logger} opts.logger
 * @param {Array<() => Promise<void> | void>} opts.tasks
 * @param {number} [opts.timeoutMs]
 * @param {(code: number) => void} [opts.exit]
 */
export function createShutdown({ logger, tasks, timeoutMs = 15_000, exit = process.exit }) {
  let started = false;

  return async function shutdown(reason, exitCode = 0) {
    if (started) {
      logger.warn({ reason }, 'Shutdown already in progress');
      return;
    }
    started = true;
    logger.info({ reason }, 'Worker shutting down');

    const timer = setTimeout(() => {
      logger.error({ timeoutMs }, 'Graceful shutdown timed out; forcing exit');
      exit(1);
    }, timeoutMs);
    timer.unref?.();

    try {
      for (const task of tasks) await task();
      clearTimeout(timer);
      logger.info('Worker stopped cleanly');
      exit(exitCode);
    } catch (err) {
      clearTimeout(timer);
      logger.error({ err }, 'Error during shutdown');
      exit(1);
    }
  };
}
