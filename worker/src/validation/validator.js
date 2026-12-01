/**
 * Check a published version: compile its reference solution with the compiler that
 * judges students, run it on every test with the same limits and comparison, and
 * record whether it passed (P8-6).
 */
import { VALIDATION_STATUS, VERSION_STATE } from '@proofwork/shared/constants';
import { ChallengeVersion } from '@proofwork/shared/models';
import { recordValidation } from '@proofwork/shared/validation';
import { judgeTests, largest } from '../evaluation/judge.js';
import { loadTests } from '../evaluation/testData.js';
import { SUBMISSION_LIMITS } from '../execution/limits.js';

/**
 * @param {object} options
 * @param {ReturnType<import('../execution/executor.js').createExecutor>} options.executor
 * @param {{ now: () => Date }} options.clock
 * @param {object} [options.logger]
 * @param {number} [options.deadlineMs]
 */
export function createValidator({
  executor,
  clock,
  logger,
  deadlineMs = SUBMISSION_LIMITS.deadlineMs,
}) {
  /** What the run of the reference solution showed. */
  async function check(version, tests, signal) {
    const failed = (reason, extra) => ({ status: VALIDATION_STATUS.FAILED, reason, ...extra });
    const source = version.referenceSolution?.sourceCode;
    if (!source?.trim()) return failed('NO_REFERENCE_SOLUTION');

    const built = await executor.compile(Buffer.from(source, 'utf8'), { signal });
    if (!built.compiled) {
      return failed('COMPILATION_FAILED', { compileOutput: built.diagnostics });
    }
    const { results, firstFailure } = await judgeTests({
      executor,
      binary: built.binary,
      tests,
      limits: version.limits,
      signal,
    });
    const maxCpuTimeMs = largest(results, 'cpuTimeMs');
    return {
      ...(firstFailure ? failed('TESTS_FAILED') : { status: VALIDATION_STATUS.PASSED }),
      tests: results.map(({ visibility, verdict, cpuTimeMs, wallTimeMs, memoryKb }) => ({
        visibility,
        verdict,
        cpuTimeMs,
        wallTimeMs,
        memoryKb,
      })),
      maxCpuTimeMs,
      maxMemoryKb: largest(results, 'memoryKb'),
      slow: maxCpuTimeMs > version.limits.timeLimitMs / 2,
    };
  }

  /**
   * @returns {Promise<null | { status: string, validated: boolean }>} null if there
   *   is no such published version
   * @throws on a platform failure; nothing is recorded then
   */
  return async function validate(challengeVersionId, { signal } = {}) {
    const deadline = AbortSignal.timeout(deadlineMs);
    const limit = AbortSignal.any([deadline, ...(signal ? [signal] : [])]);
    const version = await ChallengeVersion.findOne({
      _id: challengeVersionId,
      state: VERSION_STATE.PUBLISHED,
    })
      .select('challengeId number tests limits +referenceSolution')
      .lean();
    if (!version) return null;

    const outcome = await check(version, await loadTests(version), limit);
    limit.throwIfAborted();
    const { validated } = await recordValidation(
      {
        challengeId: version.challengeId,
        challengeVersionId: version._id,
        versionNumber: version.number,
        ...outcome,
        ...executor.engine,
      },
      { now: clock.now() },
    );
    logger?.info(
      {
        challengeVersionId: String(version._id),
        status: outcome.status,
        reason: outcome.reason,
        slow: outcome.slow,
      },
      'Challenge version checked',
    );
    return { status: outcome.status, validated };
  };
}
