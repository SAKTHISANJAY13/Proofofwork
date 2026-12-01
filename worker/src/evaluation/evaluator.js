/**
 * Grade one claimed submission: load what was sent and the version it was sent for,
 * compile, run every test, and settle the result under the claim's lease.
 *
 * This is the handler of `processors/evaluation.js`: it records its own outcome,
 * conditional on the token, and throws on any platform failure.
 */
import {
  EVALUATION_LIMITS,
  SUBMISSION_STATE,
  TEST_VISIBILITY,
  VERDICT,
  VERSION_STATE,
} from '@proofwork/shared/constants';
import { ChallengeVersion, Submission } from '@proofwork/shared/models';
import { settleSubmission } from '@proofwork/shared/submissions';
import { ExecutionFailure } from '../execution/executor.js';
import { SUBMISSION_LIMITS } from '../execution/limits.js';
import { COMPARISON } from './compare.js';
import { judgeTests, largest } from './judge.js';
import { preview } from './preview.js';
import { loadTests } from './testData.js';

/** Rises whenever a change could judge the same program differently. */
export const EVALUATOR_VERSION = 1;

const isPublic = (test) => test.visibility === TEST_VISIBILITY.PUBLIC;

/** What is stored about one test. Output only for public tests. */
function testRecord(result) {
  const shown = isPublic(result) && result.stdout;
  const output = shown ? preview(result.stdout, EVALUATION_LIMITS.OUTPUT_PREVIEW_BYTES_MAX) : null;
  return {
    testCaseId: result.testCaseId,
    visibility: result.visibility,
    verdict: result.verdict,
    cpuTimeMs: result.cpuTimeMs,
    wallTimeMs: result.wallTimeMs,
    memoryKb: result.memoryKb,
    note: result.note,
    outputPreview: output?.text ?? null,
    outputTruncated: output?.truncated ?? false,
  };
}

function judged({ results, firstFailure }) {
  const passed = results.filter((r) => r.verdict === VERDICT.ACCEPTED).length;
  return {
    verdict: firstFailure?.verdict ?? VERDICT.ACCEPTED,
    testsPassed: passed,
    testsTotal: results.length,
    score: Math.floor((passed * 100) / results.length),
    maxCpuTimeMs: largest(results, 'cpuTimeMs'),
    maxWallTimeMs: largest(results, 'wallTimeMs'),
    maxMemoryKb: largest(results, 'memoryKb'),
    compileOutput: null,
    // How it crashed is kept only for a public test: the program chooses its exit
    // code, and on a hidden test that would carry hidden data out.
    runtimeError: firstFailure && isPublic(firstFailure) ? firstFailure.runtimeError : null,
    firstFailure: firstFailure && {
      visibility: firstFailure.visibility,
      verdict: firstFailure.verdict,
    },
    tests: results.map(testRecord),
  };
}

function notCompiled(tests, diagnostics) {
  return {
    verdict: VERDICT.COMPILATION_ERROR,
    testsPassed: 0,
    testsTotal: tests.length,
    score: 0,
    compileOutput: diagnostics,
    tests: tests.map(({ testCaseId, visibility }) => ({ testCaseId, visibility, verdict: null })),
  };
}

/**
 * @param {object} options
 * @param {ReturnType<import('../execution/executor.js').createExecutor>} options.executor
 * @param {{ now: () => Date }} options.clock
 * @param {string} options.workerId
 * @param {object} [options.logger]
 * @param {number} [options.deadlineMs] the longest one evaluation may take
 */
export function createEvaluator({
  executor,
  clock,
  workerId,
  logger,
  deadlineMs = SUBMISSION_LIMITS.deadlineMs,
}) {
  return async function evaluate({ submission, token, signal }) {
    const startedAt = clock.now();
    const deadline = AbortSignal.timeout(deadlineMs);
    const limit = AbortSignal.any([deadline, ...(signal ? [signal] : [])]);

    // The version named at submitting, whatever has been published or archived since.
    const { challengeVersionId } = submission.challengeSnapshot;
    const version = await ChallengeVersion.findOne({
      _id: challengeVersionId,
      challengeId: submission.challengeId,
      state: VERSION_STATE.PUBLISHED,
    })
      .select('challengeId tests limits validatedAt')
      .lean();
    if (!version?.validatedAt) throw new ExecutionFailure('the version can’t be graded');
    const tests = await loadTests(version);

    // Read under the claim: if it is no longer ours, there is nothing to do.
    const held = await Submission.findOne({
      _id: submission._id,
      state: SUBMISSION_STATE.PROCESSING,
      'lease.token': token,
    })
      .select('+sourceCode')
      .lean();
    if (!held) return;

    const built = await executor.compile(Buffer.from(held.sourceCode, 'utf8'), { signal: limit });
    const outcome = built.compiled
      ? judged(
          await judgeTests({
            executor,
            binary: built.binary,
            tests,
            limits: version.limits,
            signal: limit,
          }),
        )
      : notCompiled(tests, built.diagnostics);

    limit.throwIfAborted();
    const evaluationId = await settleSubmission(held._id, {
      token,
      now: clock.now(),
      evaluation: {
        ...outcome,
        engine: {
          evaluatorVersion: EVALUATOR_VERSION,
          comparison: COMPARISON,
          ...executor.engine,
          workerId,
        },
        startedAt,
        finishedAt: clock.now(),
      },
    });
    const submissionId = String(held._id);
    if (evaluationId) {
      logger?.info(
        { submissionId, verdict: outcome.verdict, passed: outcome.testsPassed },
        'Submission evaluated',
      );
    } else {
      logger?.warn({ submissionId }, 'A result arrived after its claim ended; discarded');
    }
  };
}
