/** Wording and formatting of results. */

export const VERDICT_EXPLANATIONS = Object.freeze({
  ACCEPTED: 'Your program passed every test.',
  WRONG_ANSWER: 'Your program ran, but at least one output didn’t match what was expected.',
  COMPILATION_ERROR: 'Your code didn’t compile, so no test was run.',
  TIME_LIMIT_EXCEEDED: 'Your program took longer than the time limit on at least one test.',
  RUNTIME_ERROR: 'Your program stopped with an error on at least one test.',
  MEMORY_LIMIT_EXCEEDED: 'Your program used more than the memory limit on at least one test.',
});

/** CPU time is measured in steps of 10 ms. */
export const formatTime = (ms) => (ms < 10 ? 'under 10 ms' : `${ms} ms`);

export const formatMemory = (kb) => `${(kb / 1024).toFixed(1)} MB`;

export const testsPassed = (passed, total) =>
  `${passed} of ${total} ${total === 1 ? 'test' : 'tests'} passed`;

/** Linux signal numbers a submitted program is likely to end with. */
const SIGNALS = Object.freeze({
  6: 'it aborted, often because of an uncaught exception or a failed assertion',
  7: 'it accessed memory in a way the machine doesn’t allow',
  8: 'an arithmetic error',
  9: 'it was killed',
  11: 'it used memory it didn’t own, or its recursion went too deep',
  25: 'it wrote a file larger than allowed',
});

/** How a program ended, from a stored signal or exit code. */
export function describeCrash({ signal, exitCode }) {
  if (signal !== null) {
    const meaning = SIGNALS[signal];
    return `The program was stopped by signal ${signal}${meaning ? `: ${meaning}` : ''}.`;
  }
  return `The program ended with exit code ${exitCode} instead of 0.`;
}
