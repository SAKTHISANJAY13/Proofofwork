import { ChallengeTestCase } from '@proofwork/shared/models';
import { TEST_VISIBILITY } from '@proofwork/shared/constants';

/**
 * The ONLY way test data reaches someone who isn't an admin. Two independent filters:
 * the version's references say which tests are public, and the query itself matches
 * only PUBLIC records of this challenge. Returns them in the version's order.
 */
export async function publicExamples(challengeId, version) {
  const ids = version.tests
    .filter((t) => t.visibility === TEST_VISIBILITY.PUBLIC)
    .map((t) => t.testCaseId);
  const records = await ChallengeTestCase.find({
    _id: { $in: ids },
    challengeId,
    visibility: TEST_VISIBILITY.PUBLIC,
  })
    .select('+input +expectedOutput explanation')
    .lean();
  const byId = new Map(records.map((r) => [String(r._id), r]));
  return ids.map((id) => byId.get(String(id))).filter(Boolean);
}
