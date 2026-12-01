/**
 * What a student receives about their own submissions. Allow-lists: no internal
 * challenge, version, test or skill ids, nothing about claims, leases or delivery,
 * and nothing about the machine that evaluated it.
 */
import { SUBMISSION_STATE, TEST_VISIBILITY, VERDICT } from '@proofwork/shared/constants';

const retryable = (submission, retryId) =>
  submission.state === SUBMISSION_STATE.INTERNAL_ERROR && !retryId;

/** The part that changes while a submission is being processed. */
export function toSubmissionStatus(submission, { retryId, result }) {
  return {
    id: String(submission._id),
    state: submission.state,
    // Null until the submission is COMPLETED.
    verdict: submission.verdict,
    testsPassed: result?.testsPassed ?? null,
    testsTotal: result?.testsTotal ?? null,
    attempt: submission.attempt,
    retryId: retryId ? String(retryId) : null,
    canRetry: retryable(submission, retryId),
    stateChangedAt: submission.stateChangedAt,
  };
}

const largest = (tests, field) => {
  const values = tests.map((t) => t[field]).filter((v) => typeof v === 'number');
  return values.length > 0 ? Math.max(...values) : null;
};

/**
 * The result in detail. Per test, public tests only; hidden tests are two counts
 * (S5). Time and memory are the largest over **public** tests: a program chooses how
 * long it runs and how much it holds, and on a hidden test that would carry hidden
 * data out.
 */
export function toEvaluationView(evaluation) {
  const open = evaluation.tests.filter((t) => t.visibility === TEST_VISIBILITY.PUBLIC);
  const closed = evaluation.tests.filter((t) => t.visibility !== TEST_VISIBILITY.PUBLIC);
  const { firstFailure, runtimeError } = evaluation;
  return {
    compiler: evaluation.engine.compiler,
    evaluatedAt: evaluation.finishedAt,
    compileOutput: evaluation.compileOutput,
    firstFailure: firstFailure && {
      visibility: firstFailure.visibility,
      verdict: firstFailure.verdict,
    },
    // Stored only when the first failing test is a public one.
    runtimeError:
      runtimeError && firstFailure?.visibility === TEST_VISIBILITY.PUBLIC
        ? { signal: runtimeError.signal, exitCode: runtimeError.exitCode }
        : null,
    cpuTimeMs: largest(open, 'cpuTimeMs'),
    memoryKb: largest(open, 'memoryKb'),
    // In the order of the challenge's examples.
    publicTests: open.map((test, index) => ({
      number: index + 1,
      verdict: test.verdict,
      cpuTimeMs: test.cpuTimeMs,
      memoryKb: test.memoryKb,
      outputTooLarge: test.note === 'OUTPUT_LIMIT',
      output: test.outputPreview,
      outputTruncated: test.outputTruncated,
    })),
    hiddenTests: {
      total: closed.length,
      passed: closed.filter((t) => t.verdict === VERDICT.ACCEPTED).length,
    },
  };
}

/** One row of the history. Never the source code. */
export function toSubmissionSummary(submission, { challenge, retryId, result }) {
  return {
    ...toSubmissionStatus(submission, { retryId, result }),
    challenge: {
      slug: submission.challengeSlug,
      title: challenge.title,
      status: challenge.status,
    },
    version: submission.challengeSnapshot.versionNumber,
    language: submission.language,
    retryOf: submission.retryOf ? String(submission.retryOf) : null,
    createdAt: submission.createdAt,
  };
}

/** The owner's own submission, source and result included. */
export function toSubmissionDetail(submission, context) {
  return {
    ...toSubmissionSummary(submission, context),
    sourceCode: submission.sourceCode,
    sourceBytes: submission.sourceBytes,
    evaluation: context.result ? toEvaluationView(context.result) : null,
  };
}
