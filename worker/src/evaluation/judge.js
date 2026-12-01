/**
 * Run a compiled program on every test of a version and judge each. Used to grade
 * submissions and to validate reference solutions, so both are judged alike.
 */
import { TEST_VISIBILITY, VERDICT } from '@proofwork/shared/constants';
import { SUBMISSION_LIMITS } from '../execution/limits.js';
import { outputsMatch } from './compare.js';

const publicFirst = (a, b) =>
  Number(a.test.visibility !== TEST_VISIBILITY.PUBLIC) -
  Number(b.test.visibility !== TEST_VISIBILITY.PUBLIC);

/**
 * Every test is run, public ones first, even after a failure. Once the program has
 * used its total run time, the remaining tests fail as too slow without running.
 *
 * @param {object} options
 * @param {ReturnType<import('../execution/executor.js').createExecutor>} options.executor
 * @param {Buffer} options.binary
 * @param {Awaited<ReturnType<import('./testData.js').loadTests>>} options.tests
 * @param {{ timeLimitMs: number, memoryLimitMb: number }} options.limits
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.totalRunMs]
 * @returns {Promise<{ results: object[], firstFailure: object | null }>} `results`
 *   in the version's order; `firstFailure` is the first in the order run
 */
export async function judgeTests({
  executor,
  binary,
  tests,
  limits,
  signal,
  totalRunMs = SUBMISSION_LIMITS.totalRunMs,
}) {
  const results = new Array(tests.length);
  let firstFailure = null;
  let spent = 0;

  const order = tests.map((test, index) => ({ test, index })).sort(publicFirst);
  for (const { test, index } of order) {
    signal?.throwIfAborted();
    let outcome;
    if (spent >= totalRunMs) {
      outcome = {
        verdict: VERDICT.TIME_LIMIT_EXCEEDED,
        cpuTimeMs: null,
        wallTimeMs: null,
        memoryKb: null,
      };
    } else {
      outcome = await executor.run({ binary, input: test.input, limits }, { signal });
      spent += outcome.wallTimeMs ?? 0;
    }
    const verdict =
      outcome.verdict ??
      (outputsMatch(outcome.stdout, test.expected) ? VERDICT.ACCEPTED : VERDICT.WRONG_ANSWER);
    results[index] = {
      testCaseId: test.testCaseId,
      visibility: test.visibility,
      verdict,
      cpuTimeMs: outcome.cpuTimeMs,
      wallTimeMs: outcome.wallTimeMs,
      memoryKb: outcome.memoryKb,
      note: outcome.note ?? null,
      runtimeError: outcome.runtimeError ?? null,
      stdout: outcome.stdout ?? null,
    };
    if (verdict !== VERDICT.ACCEPTED) firstFailure ??= results[index];
  }
  return { results, firstFailure };
}

/** The largest value of a measurement, or null if nothing was measured. */
export const largest = (results, field) => {
  const values = results.map((r) => r[field]).filter((v) => v !== null);
  return values.length > 0 ? Math.max(...values) : null;
};
