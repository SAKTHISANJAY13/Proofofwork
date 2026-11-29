import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { Submission } from '@proofwork/shared/models';
import { SUBMISSION_STATE } from '@proofwork/shared/constants';
import { clearDb, connectTestDb, disconnectTestDb } from './helpers.js';
import { createSubmission, stored, submissionData } from './submissions.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const refused = /Submission update refused/;

describe('Submission model: creating', () => {
  it('starts queued, unclaimed, due at once, with no verdict', async () => {
    const now = new Date('2026-05-01T10:00:00Z');
    const created = await createSubmission({ now });
    expect(await stored(created._id)).toMatchObject({
      state: 'QUEUED',
      claims: 0,
      lease: null,
      failure: null,
      verdict: null,
      retryOf: null,
      attempt: 1,
      createdAt: now,
      stateChangedAt: now,
      dispatch: { nextAttemptAt: now, deliveries: 0, lastDeliveredAt: null },
    });
  });

  it('has no states besides the three processing states', () => {
    expect(Object.values(SUBMISSION_STATE)).toEqual(['QUEUED', 'PROCESSING', 'INTERNAL_ERROR']);
  });

  it.each([
    ['a processing state', { state: 'PROCESSING' }],
    ['a failed state', { state: 'INTERNAL_ERROR' }],
    ['a used claim', { claims: 1 }],
    ['a lease', { lease: { token: 't', workerId: 'w', expiresAt: new Date() } }],
  ])('can’t be created with %s', async (_name, over) => {
    await expect(createSubmission(over)).rejects.toThrow(refused);
    expect(await Submission.countDocuments()).toBe(0);
  });

  it.each(['ACCEPTED', 'WRONG_ANSWER', 'INTERNAL_ERROR', ''])(
    'refuses the verdict "%s"',
    async (verdict) => {
      await expect(createSubmission({ verdict })).rejects.toThrow(/verdict/);
    },
  );

  it('keeps source code out of ordinary reads, and stores it exactly', async () => {
    const sourceCode = '  // spaces, tabs\tand CRLF stay\r\nint main(){}\r\n\n';
    const created = await createSubmission({ sourceCode });
    expect((await Submission.findById(created._id).lean()).sourceCode).toBeUndefined();
    expect((await stored(created._id)).sourceCode).toBe(sourceCode);
  });

  it.each([
    ['empty', ''],
    ['blank', ' \n\t '],
    ['too large', 'é'.repeat(32 * 1024 + 1)],
    ['with a null byte', 'int main(){} // SECRET\0'],
    ['with a lone surrogate', 'int main(){} // SECRET\ud800'],
  ])('refuses source that is %s, without quoting it', async (_name, sourceCode) => {
    const error = await createSubmission({
      sourceCode,
      sourceHash: 'x',
      sourceBytes: 1,
    }).catch((e) => e);
    expect(error.name).toBe('ValidationError');
    expect(error.message).toContain('sourceCode');
    expect(error.message).not.toContain('SECRET');
  });

  it('accepts exactly 64 KB of UTF-8', async () => {
    await expect(createSubmission({ sourceCode: 'é'.repeat(32 * 1024) })).resolves.toBeDefined();
  });
});

describe('Submission model: uniqueness is enforced by the database', () => {
  it('one submission per student and request id', async () => {
    const first = await createSubmission();
    const { studentId, requestId } = first;
    await expect(createSubmission({ studentId, requestId })).rejects.toMatchObject({ code: 11000 });
    // Another student may use the same value.
    await expect(createSubmission({ requestId })).resolves.toBeDefined();
  });

  it('one retry per submission, while any number retry nothing', async () => {
    const original = await createSubmission();
    await createSubmission();
    const retryOf = original._id;
    await createSubmission({ retryOf, attempt: 2 });
    await expect(createSubmission({ retryOf, attempt: 2 })).rejects.toMatchObject({ code: 11000 });
    expect(await Submission.countDocuments({ retryOf: null })).toBe(2);
  });

  it('has exactly the documented indexes', async () => {
    const indexes = await Submission.collection.indexes();
    const summary = indexes
      .map((i) => `${JSON.stringify(i.key)}${i.unique ? ' unique' : ''}`)
      .sort();
    expect(summary).toEqual(
      [
        '{"_id":1}',
        '{"retryOf":1} unique',
        '{"state":1,"dispatch.nextAttemptAt":1}',
        '{"state":1,"lease.expiresAt":1}',
        '{"studentId":1,"challengeSlug":1,"createdAt":-1,"_id":-1}',
        '{"studentId":1,"createdAt":-1,"_id":-1}',
        '{"studentId":1,"requestId":1} unique',
      ].sort(),
    );
    expect(indexes.find((i) => i.key.retryOf).partialFilterExpression).toEqual({
      retryOf: { $type: 'objectId' },
    });
  });
});

describe('Submission model: what was sent never changes', () => {
  const other = () => new mongoose.Types.ObjectId();
  const attempts = {
    studentId: other(),
    challengeId: other(),
    challengeSlug: 'another',
    challengeSnapshot: {},
    'challengeSnapshot.versionNumber': 2,
    'challengeSnapshot.limits.timeLimitMs': 9999,
    language: 'cpp17',
    sourceCode: 'changed',
    sourceHash: 'changed',
    sourceBytes: 3,
    requestId: 'changed',
    retryOf: other(),
    attempt: 5,
    createdAt: new Date(0),
    verdict: 'ACCEPTED',
    somethingNew: 1,
  };

  it.each(Object.entries(attempts))(
    'refuses to update %s, by every method',
    async (path, value) => {
      const { _id } = await createSubmission();
      const before = await stored(_id);
      for (const update of [{ [path]: value }, { $set: { [path]: value } }]) {
        await expect(Submission.updateOne({ _id }, update)).rejects.toThrow(refused);
        await expect(Submission.updateMany({}, update)).rejects.toThrow(refused);
        await expect(Submission.findOneAndUpdate({ _id }, update)).rejects.toThrow(refused);
        await expect(Submission.findByIdAndUpdate(_id, update)).rejects.toThrow(refused);
      }
      expect(await stored(_id)).toEqual(before);
    },
  );

  it.each([
    [{ $unset: { sourceCode: 1 } }],
    [{ $rename: { lease: 'sourceCode' } }],
    [[{ $set: { sourceCode: 'x' } }]],
  ])('refuses %j', async (update) => {
    const { _id } = await createSubmission();
    await expect(Submission.updateOne({ _id }, update, { updatePipeline: true })).rejects.toThrow();
    expect((await stored(_id)).sourceCode).toContain('main');
  });

  it('refuses replacement, save() and upsert', async () => {
    const created = await createSubmission();
    const { _id } = created;
    await expect(Submission.replaceOne({ _id }, submissionData())).rejects.toThrow(refused);
    await expect(Submission.findOneAndReplace({ _id }, submissionData())).rejects.toThrow(refused);
    created.sourceCode = 'changed';
    await expect(created.save()).rejects.toThrow(refused);

    const gone = new mongoose.Types.ObjectId();
    await expect(
      Submission.updateOne(
        { _id: gone, state: 'PROCESSING' },
        { $set: { state: 'QUEUED' } },
        { upsert: true },
      ),
    ).rejects.toThrow(/never upserted/);
    expect(await Submission.countDocuments()).toBe(1);
  });

  it('requires a state change to name the state it moves from', async () => {
    const { _id } = await createSubmission();
    await expect(Submission.updateOne({ _id }, { $set: { state: 'PROCESSING' } })).rejects.toThrow(
      /filter by the current state/,
    );
    expect((await stored(_id)).state).toBe('QUEUED');
  });

  it.each([
    [{ $set: { claims: 0 } }],
    [{ claims: 0 }],
    [{ $inc: { claims: -1 } }],
    [{ $inc: { claims: 2 } }],
  ])('never lets claims be reset or rewritten: %j', async (update) => {
    const { _id } = await createSubmission();
    await expect(Submission.updateOne({ _id, state: 'QUEUED' }, update)).rejects.toThrow(
      /claims can only be incremented/,
    );
  });

  it('can be deleted (account deletion)', async () => {
    const { studentId } = await createSubmission();
    await Submission.deleteMany({ studentId });
    expect(await Submission.countDocuments()).toBe(0);
  });
});
