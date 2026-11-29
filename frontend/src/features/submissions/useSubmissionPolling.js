import { useCallback, useEffect, useRef, useState } from 'react';
import { submissionsApi } from './api.js';
import { ACTIVE_STATES } from './constants.js';

export const POLL = Object.freeze({
  FIRST_MS: 1000,
  FACTOR: 1.5,
  MAX_MS: 5000,
  /** After a failed check the wait doubles, up to this. */
  ERROR_MAX_MS: 30_000,
  RATE_LIMITED_MS: 30_000,
  /** Total waiting before giving up until asked again (D8). */
  LIMIT_MS: 2 * 60 * 1000,
});

/** Nothing is gained by asking again: signed out, or there is no such submission. */
const FINAL_ERRORS = new Set([401, 403, 404]);

/**
 * Keep a submission's status current while it can still change. Waits grow from 1 s
 * to 5 s; checking pauses while the tab is hidden, stops at a final state, after two
 * minutes and when the page goes away, and slows down on errors and rate limits.
 *
 * @param {object} options
 * @param {string} options.id
 * @param {boolean} options.active whether the state can still change
 * @param {(status: object) => void} options.onStatus
 * @param {(error: Error) => void} options.onGone the submission can't be read any more
 */
export function useSubmissionPolling({ id, active, onStatus, onGone }) {
  const [round, setRound] = useState(0);
  const [result, setResult] = useState({ round: 0, stopped: false, problem: null });
  const callbacks = useRef({ onStatus, onGone });
  useEffect(() => {
    callbacks.current = { onStatus, onGone };
  });

  useEffect(() => {
    if (!active) return undefined;
    let timer = null;
    let controller = null;
    let delay = POLL.FIRST_MS;
    let waited = 0;
    let finished = false;
    const report = (changes) => setResult({ round, stopped: false, problem: null, ...changes });

    function schedule() {
      // Hidden tabs don't poll; becoming visible schedules the next check.
      if (finished || timer || controller || document.hidden) return;
      timer = setTimeout(check, delay);
    }

    async function check() {
      timer = null;
      waited += delay;
      controller = new AbortController();
      try {
        const status = await submissionsApi.status(id, { signal: controller.signal });
        if (finished) return;
        report({});
        callbacks.current.onStatus(status);
        if (!ACTIVE_STATES.includes(status.state)) {
          finished = true;
          return;
        }
        delay = Math.min(delay * POLL.FACTOR, POLL.MAX_MS);
      } catch (error) {
        if (finished) return;
        if (FINAL_ERRORS.has(error.status)) {
          finished = true;
          callbacks.current.onGone(error);
          return;
        }
        delay =
          error.status === 429 ? POLL.RATE_LIMITED_MS : Math.min(delay * 2, POLL.ERROR_MAX_MS);
        report({ problem: error });
      }
      controller = null;
      if (waited >= POLL.LIMIT_MS) {
        finished = true;
        setResult((previous) => ({ ...previous, round, stopped: true }));
        return;
      }
      schedule();
    }

    function onVisibility() {
      if (document.hidden) {
        clearTimeout(timer);
        timer = null;
      } else {
        schedule();
      }
    }

    document.addEventListener('visibilitychange', onVisibility);
    schedule();
    return () => {
      finished = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [id, active, round]);

  const checkAgain = useCallback(() => setRound((r) => r + 1), []);
  const current = result.round === round;
  return {
    stopped: active && current && result.stopped,
    problem: active && current ? result.problem : null,
    checkAgain,
  };
}
