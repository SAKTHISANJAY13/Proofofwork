import { ChallengeTestCase } from '@proofwork/shared/models';
import { ExecutionFailure } from '../execution/executor.js';

/**
 * The tests of a version, in the version's order, with their data. The only place the
 * worker reads hidden inputs and expected outputs: they stay in this process and are
 * never logged, queued, stored again or sent to the sandbox (inputs excepted, one at
 * a time, as the program's input).
 *
 * @param {{ challengeId: unknown, tests: { testCaseId: unknown, visibility: string }[] }} version
 * @returns {Promise<{ testCaseId: unknown, visibility: string, input: Buffer,
 *   expected: Buffer }[]>}
 * @throws {ExecutionFailure} if any test is missing: nothing is judged on part of them
 */
export async function loadTests(version) {
  const ids = version.tests.map((t) => t.testCaseId);
  const records = await ChallengeTestCase.find({
    _id: { $in: ids },
    challengeId: version.challengeId,
  })
    .select('+input +expectedOutput')
    .lean();
  const byId = new Map(records.map((r) => [String(r._id), r]));

  const tests = version.tests.map(({ testCaseId, visibility }) => {
    const record = byId.get(String(testCaseId));
    if (typeof record?.input !== 'string' || typeof record.expectedOutput !== 'string') {
      throw new ExecutionFailure('the version’s test data is incomplete');
    }
    return {
      testCaseId,
      // The version's record of visibility is what was published.
      visibility,
      input: Buffer.from(record.input, 'utf8'),
      expected: Buffer.from(record.expectedOutput, 'utf8'),
    };
  });
  if (tests.length === 0) throw new ExecutionFailure('the version has no tests');
  return tests;
}
