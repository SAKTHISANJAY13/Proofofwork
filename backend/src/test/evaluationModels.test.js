import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { ChallengeValidation, Evaluation, Submission } from '@proofwork/shared/models';
import { EVALUATION_LIMITS } from '@proofwork/shared/constants';
import {
  claimSubmission,
  findDueSubmissions,
  releaseExpiredLeases,
  releaseSubmission,
  renewLease,
  settleSubmission,
} from '@proofwork/shared/submissions';
import { clearDb, connectTestDb, createTestClock, disconnectTestDb } from './helpers.js';
import { createSubmission, evaluationData, stored } from './submissions.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const MINUTE = 60_000;
const id = () => new mongoose.Types.ObjectId();

async function claimed(over) {
  const clock = createTestClock(Date.parse('2026-05-01T10:00:00Z'));
  const submission = await createSubmission({ now: clock.now(), ...over });
  const { _id } = submission;
  const { token } = await claimSubmission(_id, { workerId: 'worker-a', now: clock.now() });
  const settle = (evaluation = evaluationData(), using = token) =>
    settleSubmission(_id, { token: using, evaluation, now: clock.now() });
  return { clock, _id, token, submission, settle };
}

describe('settling a submission', () => {
  it('stores the verdict, the evaluation and the end of the claim together', async () => {
    const { clock, _id, submission, settle } = await claimed();
    const before = await stored(_id);
    const evaluationId = await settle(evaluationData({ verdict: 'WRONG_ANSWER', score: 0 }));

    const after = await stored(_id);
    expect(after).toMatchObject({
      state: 'COMPLETED',
      verdict: 'WRONG_ANSWER',
      claims: 1,
      faults: 0,
      lease: null,
      failure: null,
      stateChangedAt: clock.now(),
      dispatch: { nextAttemptAt: null },
    });
    expect(String(after.evaluationId)).toBe(evaluationId);
    expect(after.sourceCode).toBe(before.sourceCode);
    expect(await Evaluation.find().lean()).toMatchObject([
      {
        _id: after.evaluationId,
        submissionId: _id,
        studentId: submission.studentId,
        challengeId: submission.challengeId,
        challengeVersionId: submission.challengeSnapshot.challengeVersionId,
        versionNumber: 1,
        claim: 1,
        reason: 'INITIAL',
        verdict: 'WRONG_ANSWER',
      },
    ]);
  });

  it('takes who and what from the submission, whatever the caller says', async () => {
    const { _id, submission, settle } = await claimed();
    await settle(
      evaluationData({
        _id: id(),
        submissionId: id(),
        studentId: id(),
        challengeVersionId: id(),
        versionNumber: 9,
        claim: 9,
      }),
    );
    expect(await Evaluation.findOne().lean()).toMatchObject({
      submissionId: _id,
      studentId: submission.studentId,
      challengeVersionId: submission.challengeSnapshot.challengeVersionId,
      versionNumber: 1,
      claim: 1,
    });
  });

  it('marks the result of a retry', async () => {
    const { settle } = await claimed({ retryOf: id(), attempt: 2 });
    await settle();
    expect(await Evaluation.findOne().lean()).toMatchObject({ reason: 'RETRY' });
  });

  it('holds no source code', async () => {
    const { settle } = await claimed({ sourceCode: 'int main() { /* MARKER */ }' });
    await settle();
    expect(JSON.stringify(await Evaluation.findOne().lean())).not.toContain('MARKER');
    expect(Evaluation.schema.path('sourceCode')).toBeUndefined();
  });

  it('happens once, however often it is repeated', async () => {
    const { _id, settle } = await claimed();
    const results = await Promise.all([settle(), settle(), settle()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const settled = await stored(_id);
    expect(await settle(evaluationData({ verdict: 'RUNTIME_ERROR' }))).toBeNull();
    expect(await stored(_id)).toEqual(settled);
    expect(await Evaluation.countDocuments()).toBe(1);
  });

  it('is refused to another token', async () => {
    const { _id, settle } = await claimed();
    expect(await settle(evaluationData(), 'guess')).toBeNull();
    expect(await stored(_id)).toMatchObject({ state: 'PROCESSING', verdict: null });
    expect(await Evaluation.countDocuments()).toBe(0);
  });

  it('is refused to a worker whose claim was taken over (stale result)', async () => {
    const { clock, _id, settle } = await claimed();
    clock.advance(3 * MINUTE);
    await releaseExpiredLeases({ now: clock.now() });
    const second = await claimSubmission(_id, { workerId: 'worker-b', now: clock.now() });

    expect(await settle(evaluationData({ verdict: 'RUNTIME_ERROR' }))).toBeNull();
    expect(await Evaluation.countDocuments()).toBe(0);

    await settle(evaluationData(), second.token);
    expect(await settle(evaluationData({ verdict: 'RUNTIME_ERROR' }))).toBeNull();
    expect(await stored(_id)).toMatchObject({ state: 'COMPLETED', verdict: 'ACCEPTED' });
    expect(await Evaluation.find().lean()).toMatchObject([{ claim: 2, verdict: 'ACCEPTED' }]);
  });

  it('changes nothing if the evaluation can’t be stored', async () => {
    const { _id, token, settle } = await claimed();
    const hiddenOutput = evaluationData({
      tests: [{ testCaseId: id(), visibility: 'HIDDEN', verdict: 'ACCEPTED', outputPreview: 'x' }],
    });
    await expect(settle(hiddenOutput)).rejects.toThrow(/Only public tests keep output/);
    expect(await stored(_id)).toMatchObject({
      state: 'PROCESSING',
      verdict: null,
      evaluationId: null,
      lease: { token },
    });
    expect(await Evaluation.countDocuments()).toBe(0);
  });

  it('leaves nothing behind if storing fails halfway', async () => {
    const { _id, settle } = await claimed();
    vi.spyOn(Evaluation, 'create').mockRejectedValueOnce(new Error('connection lost'));
    await expect(settle()).rejects.toThrow('connection lost');
    vi.restoreAllMocks();
    expect(await stored(_id)).toMatchObject({ state: 'PROCESSING', verdict: null });
    // The same claim can still settle.
    expect(await settle()).toEqual(expect.any(String));
  });

  it('recreates nothing for a deleted submission', async () => {
    const { settle } = await claimed();
    await Submission.deleteMany({});
    expect(await settle()).toBeNull();
    expect(await Submission.countDocuments()).toBe(0);
    expect(await Evaluation.countDocuments()).toBe(0);
  });

  it('is final: nothing can claim, release, renew, sweep or deliver it', async () => {
    const { clock, _id, token, settle } = await claimed();
    await settle();
    const final = await stored(_id);
    clock.advance(24 * 60 * MINUTE);
    const now = clock.now();
    expect(await claimSubmission(_id, { workerId: 'w', now })).toBeNull();
    expect(await releaseSubmission(_id, { token, now, fault: true })).toBeNull();
    expect(await renewLease(_id, { token, now })).toBe(false);
    expect(await releaseExpiredLeases({ now })).toEqual({ requeued: [], failed: [] });
    expect(await findDueSubmissions({ now })).toEqual([]);
    expect(await stored(_id)).toEqual(final);
  });
});

describe('Evaluation model', () => {
  const record = (over = {}) => ({
    ...evaluationData(),
    submissionId: id(),
    studentId: id(),
    challengeId: id(),
    challengeVersionId: id(),
    versionNumber: 1,
    claim: 1,
    reason: 'INITIAL',
    ...over,
  });

  it.each([
    ['updateOne', (_id) => Evaluation.updateOne({ _id }, { verdict: 'ACCEPTED' })],
    ['updateMany', () => Evaluation.updateMany({}, { score: 100 })],
    ['findByIdAndUpdate', (_id) => Evaluation.findByIdAndUpdate(_id, { score: 100 })],
    ['replaceOne', (_id) => Evaluation.replaceOne({ _id }, record())],
    ['findOneAndReplace', (_id) => Evaluation.findOneAndReplace({ _id }, record())],
  ])('is only ever added: %s is refused', async (_name, attempt) => {
    const { _id } = await Evaluation.create(record({ verdict: 'WRONG_ANSWER', score: 0 }));
    await expect(attempt(_id)).rejects.toThrow(/immutable/);
    expect(await Evaluation.findById(_id).lean()).toMatchObject({ score: 0 });
  });

  it('is never re-saved, and can be deleted with its account', async () => {
    const evaluation = await Evaluation.create(record());
    evaluation.score = 0;
    await expect(evaluation.save()).rejects.toThrow(/immutable/);
    await Evaluation.deleteMany({ studentId: evaluation.studentId });
    expect(await Evaluation.countDocuments()).toBe(0);
  });

  it('allows one result per claim of a submission', async () => {
    const submissionId = id();
    await Evaluation.create(record({ submissionId }));
    await expect(Evaluation.create(record({ submissionId }))).rejects.toMatchObject({
      code: 11000,
    });
    await Evaluation.create(record({ submissionId, claim: 2 }));
  });

  it.each([
    ['compiler output', (text) => ({ compileOutput: text }), 'COMPILE_OUTPUT_BYTES_MAX'],
    [
      'program output',
      (text) => ({
        tests: [{ testCaseId: id(), visibility: 'PUBLIC', outputPreview: text }],
      }),
      'OUTPUT_PREVIEW_BYTES_MAX',
    ],
  ])('bounds %s in bytes, without quoting it in the error', async (_name, with_, limit) => {
    const max = EVALUATION_LIMITS[limit];
    await expect(Evaluation.create(record(with_('é'.repeat(max / 2))))).resolves.toBeDefined();
    const error = await Evaluation.create(record(with_(`MARKER${'é'.repeat(max / 2)}`))).catch(
      (e) => e,
    );
    expect(error.name).toBe('ValidationError');
    expect(error.message).toContain('too long');
    expect(error.message).not.toContain('MARKER');
  });

  it('has no verdict for a platform failure', async () => {
    await expect(Evaluation.create(record({ verdict: 'INTERNAL_ERROR' }))).rejects.toThrow(
      /verdict/,
    );
    await expect(Evaluation.create(record({ verdict: null }))).rejects.toThrow(/verdict/);
  });

  it('has the documented indexes', async () => {
    const indexes = await Evaluation.collection.indexes();
    expect(indexes.map((i) => `${JSON.stringify(i.key)}${i.unique ? ' unique' : ''}`)).toEqual(
      expect.arrayContaining([
        '{"submissionId":1,"claim":1} unique',
        '{"studentId":1,"challengeId":1}',
      ]),
    );
    expect(indexes).toHaveLength(3);
  });
});

describe('ChallengeValidation model', () => {
  const record = (over = {}) => ({
    challengeId: id(),
    challengeVersionId: id(),
    versionNumber: 1,
    status: 'PASSED',
    imageId: 'sha256:test',
    runtime: 'runsc',
    compiler: 'g++ (test)',
    finishedAt: new Date(),
    ...over,
  });

  it('is only ever added', async () => {
    const result = await ChallengeValidation.create(record({ status: 'FAILED' }));
    await expect(
      ChallengeValidation.updateOne({ _id: result._id }, { status: 'PASSED' }),
    ).rejects.toThrow(/immutable/);
    result.status = 'PASSED';
    await expect(result.save()).rejects.toThrow(/immutable/);
  });

  it('names no person and holds no test data or solution', () => {
    const paths = [
      ...Object.keys(ChallengeValidation.schema.paths),
      ...Object.keys(ChallengeValidation.schema.path('tests').schema.paths),
    ];
    // The compiler's messages are the one text kept (administrators only).
    expect(paths.filter((p) => /user|student|input|output|source/i.test(p))).toEqual([
      'compileOutput',
    ]);
  });

  it('accepts only the listed failure reasons', async () => {
    await expect(
      ChallengeValidation.create(record({ status: 'FAILED', reason: 'something' })),
    ).rejects.toThrow(/reason/);
    await ChallengeValidation.create(record({ status: 'FAILED', reason: 'TESTS_FAILED' }));
  });
});
