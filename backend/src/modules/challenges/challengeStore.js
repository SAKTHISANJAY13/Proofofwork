import { AuditLog, Challenge, ChallengeTestCase, ChallengeVersion } from '@proofwork/shared/models';
import { AUDIT_TARGET_TYPES, VERSION_STATE } from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import { withTransaction } from '../../lib/transaction.js';

/**
 * Every write to challenges, versions and test cases goes through this module, so the
 * rules that keep published versions intact are in one place.
 */

export const challengeNotFound = () => new AppError('NOT_FOUND', 404, 'Challenge not found.');
export const testCaseNotFound = () => new AppError('NOT_FOUND', 404, 'Test case not found.');
export const conflict = (message) => new AppError('CONFLICT', 409, message);
const staleRevision = () =>
  new AppError(
    'STALE_REVISION',
    409,
    'This challenge changed after you opened it. Reload it and try again.',
  );

/**
 * Concurrency guard, the FIRST operation of every transaction on an existing
 * challenge. It bumps the revision only if it is still the one the admin saw, and
 * writing the challenge makes concurrent changes conflict: MongoDB retries the later
 * one, which then finds a newer revision. So edits, publishing, archiving and
 * deletion never interleave and never silently overwrite each other.
 */
export async function guardChallenge(challengeId, revision, session) {
  const challenge = await Challenge.findOneAndUpdate(
    { _id: challengeId, revision },
    { $inc: { revision: 1 } },
    { session, returnDocument: 'after' },
  ).lean();
  if (challenge) return challenge;
  if (await Challenge.exists({ _id: challengeId }).session(session)) throw staleRevision();
  throw challengeNotFound();
}

/**
 * Run `fn` in a transaction that holds the guard on a challenge with a draft.
 * `fn` must be safe to run twice (withTransaction retries it).
 */
export function withDraft(challengeId, revision, fn) {
  return withTransaction(async (session) => {
    const challenge = await guardChallenge(challengeId, revision, session);
    if (!challenge.draftVersionId) {
      throw conflict('There is no draft to change. Start a new version first.');
    }
    const draft = await ChallengeVersion.findById(challenge.draftVersionId).session(session).lean();
    return fn({ challenge, draft, session });
  });
}

/**
 * A model error can quote the value it refused. These documents hold hidden test data
 * and reference solutions, so keep only the field names before it can reach a log.
 */
async function withoutValues(write) {
  try {
    return await write;
  } catch (err) {
    if (err?.name !== 'ValidationError' && err?.name !== 'CastError') throw err;
    const fields = Object.keys(err.errors ?? { [err.path]: true }).join(', ');
    // eslint-disable-next-line preserve-caught-error -- the cause holds the values
    throw new Error(`Challenge data failed model validation: ${fields}`);
  }
}

export async function insertChallenge(challenge, session) {
  await Challenge.create([challenge], { session });
}

export function updateChallenge(challengeId, set, session) {
  return Challenge.updateOne({ _id: challengeId }, { $set: set }, { session, runValidators: true });
}

export async function insertVersion(version, session) {
  await withoutValues(ChallengeVersion.create([version], { session }));
}

/** Change a draft. A published version can't match this filter. */
export async function updateDraft(versionId, set, session) {
  const { matchedCount } = await withoutValues(
    ChallengeVersion.updateOne(
      { _id: versionId, state: VERSION_STATE.DRAFT },
      { $set: set },
      { session, runValidators: true },
    ),
  );
  if (matchedCount !== 1) throw conflict('This version can no longer be changed.');
}

export async function insertTestCase(testCase, session) {
  const [created] = await withoutValues(ChallengeTestCase.create([testCase], { session }));
  return created;
}

/**
 * Delete those of `testCaseIds` that no version refers to any more. Call after the
 * draft stopped referring to them, in the same transaction.
 */
export async function deleteUnreferencedTestCases(challengeId, testCaseIds, session) {
  if (!testCaseIds.length) return;
  const referenced = await ChallengeVersion.find({
    challengeId,
    'tests.testCaseId': { $in: testCaseIds },
  })
    .distinct('tests.testCaseId')
    .session(session);
  const kept = new Set(referenced.map(String));
  const unused = testCaseIds.filter((id) => !kept.has(String(id)));
  if (unused.length) {
    await ChallengeTestCase.deleteMany({ _id: { $in: unused }, challengeId }, { session });
  }
}

export function deleteDraftVersion(versionId, session) {
  return ChallengeVersion.deleteOne({ _id: versionId, state: VERSION_STATE.DRAFT }, { session });
}

/** Everything belonging to a challenge that was never published (it has only drafts). */
export async function deleteUnpublishedChallenge(challengeId, session) {
  await ChallengeVersion.deleteMany({ challengeId, state: VERSION_STATE.DRAFT }, { session });
  await ChallengeTestCase.deleteMany({ challengeId }, { session });
  await Challenge.deleteOne({ _id: challengeId }, { session });
}

/**
 * Audit a challenge event inside the transaction that made it. `details` holds ids,
 * numbers and short labels only, never challenge text or test data.
 */
export function recordChallengeAudit(session, { action, challengeId, actor, details, at }) {
  return AuditLog.create(
    [
      {
        action,
        role: actor.role,
        actorId: actor.id,
        targetType: AUDIT_TARGET_TYPES.CHALLENGE,
        targetId: challengeId,
        details,
        at,
      },
    ],
    { session },
  );
}
