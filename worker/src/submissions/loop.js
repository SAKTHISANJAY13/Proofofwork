/**
 * Run `task` now and then again `intervalMs` after each run ends, so runs never
 * overlap. A failed run is reported and the next one still happens.
 */
export function createLoop({ task, intervalMs, onError }) {
  let timer = null;
  let running = Promise.resolve();
  let stopped = true;

  async function run() {
    try {
      await task();
    } catch (err) {
      onError(err);
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  }
  function tick() {
    running = run();
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      tick();
    },
    /** No further runs; resolves when the current one has finished. */
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
