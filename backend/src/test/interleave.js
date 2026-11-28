import { expect, vi } from 'vitest';

/**
 * Force a dangerous ordering instead of hoping to hit it. Run `first`; when it calls
 * `Model.method` inside its transaction, start `second` and hold `first` until
 * `second` finishes or `wait` ms pass. The pause comes just before that call, or just
 * after it with `{ after: true }` (when the write it makes must already be in place).
 * Reports whether `second` managed to finish while `first` was still open. Keep the
 * short default when expecting it to be blocked; pass a long `wait` when expecting it
 * to get through, so a slow machine doesn't fail the test. Callers restore mocks
 * afterwards (vi.restoreAllMocks).
 */
export async function interleave(Model, method, first, second, options = {}) {
  const { after = false, wait = 400 } = options;
  const original = Model[method].bind(Model);
  let competitor;
  let finishedWhileOpen = false;
  async function pause() {
    let done = false;
    competitor = second().then(
      (res) => ((done = true), res),
      (error) => ((done = true), { error }), // a service call that was refused
    );
    let timer;
    await Promise.race([competitor, new Promise((resolve) => (timer = setTimeout(resolve, wait)))]);
    clearTimeout(timer);
    finishedWhileOpen = done;
  }
  vi.spyOn(Model, method).mockImplementationOnce(async (...args) => {
    if (!after) {
      await pause();
      return original(...args);
    }
    const result = await original(...args);
    await pause();
    return result;
  });
  const firstResult = await first();
  expect(competitor, `${Model.modelName}.${method} was never reached`).toBeDefined();
  return { first: firstResult, second: await competitor, finishedWhileOpen };
}

/** For orderings where the second operation should get through while the first waits. */
export const UNBLOCKED = Object.freeze({ wait: 10_000 });

/** Wrap a service call so it reports how it ended instead of throwing. */
export const outcomeOf = (call) => () =>
  call().then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
