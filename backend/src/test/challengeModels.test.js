import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { Challenge, ChallengeTestCase, ChallengeVersion } from '@proofwork/shared/models';
import { CHALLENGE_LIMITS } from '@proofwork/shared/constants';
import { insertTestCase, insertVersion } from '../modules/challenges/challengeStore.js';
import { clearDb, connectTestDb, disconnectTestDb } from './helpers.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const challengeId = new mongoose.Types.ObjectId();
const challengeData = (over = {}) => ({
  slug: 'sum',
  listing: { title: 'Sum', titleKey: 'sum', difficulty: 'EASY', skillIds: [] },
  ...over,
});
const versionData = (over = {}) => ({
  challengeId,
  number: 1,
  title: 'Sum',
  difficulty: 'EASY',
  ...over,
});

describe('Challenge model', () => {
  it('starts as a draft at revision 1, with a unique address and no user ids', async () => {
    const challenge = await Challenge.create(challengeData());
    expect(challenge).toMatchObject({ status: 'DRAFT', revision: 1, latestVersionNumber: 1 });
    await expect(Challenge.create(challengeData())).rejects.toMatchObject({ code: 11000 });
    const userPaths = Object.entries(Challenge.schema.paths).filter(
      ([, path]) => path.options.ref === 'User',
    );
    expect(userPaths).toEqual([]);
  });

  it('has the indexes the lists need', async () => {
    const keys = (await Challenge.collection.indexes()).map((i) => JSON.stringify(i.key));
    expect(keys).toEqual(
      expect.arrayContaining([
        '{"slug":1}',
        '{"status":1,"publishedAt":-1,"_id":-1}',
        '{"status":1,"listing.difficulty":1,"publishedAt":-1,"_id":-1}',
        '{"status":1,"listing.skillIds":1,"publishedAt":-1,"_id":-1}',
        '{"createdAt":-1,"_id":-1}',
      ]),
    );
  });
});

describe('ChallengeVersion model', () => {
  it('allows one draft per challenge and one version per number', async () => {
    await ChallengeVersion.create(versionData());
    await expect(ChallengeVersion.create(versionData({ number: 2 }))).rejects.toMatchObject({
      code: 11000,
    });
    await expect(
      ChallengeVersion.create(versionData({ state: 'PUBLISHED' })),
    ).rejects.toMatchObject({ code: 11000 });
    await ChallengeVersion.create(versionData({ number: 2, state: 'PUBLISHED' }));
  });

  it('defaults the limits and language, and hides the reference solution', async () => {
    await ChallengeVersion.create(
      versionData({ referenceSolution: { language: 'cpp17', sourceCode: 'int main() {}' } }),
    );
    const stored = await ChallengeVersion.findOne().lean();
    expect(stored.limits).toEqual({ timeLimitMs: 1000, memoryLimitMb: 256 });
    expect(stored.languages).toEqual(['cpp17']);
    expect(stored.referenceSolution).toBeUndefined();
    expect(stored.validatedAt).toBeNull();
  });

  const published = async () => {
    const version = await ChallengeVersion.create(versionData({ state: 'PUBLISHED' }));
    return { version, id: version._id };
  };

  it.each([
    ['updateOne', (id) => ChallengeVersion.updateOne({ _id: id }, { title: 'x' })],
    ['updateMany', () => ChallengeVersion.updateMany({}, { title: 'x' })],
    ['findOneAndUpdate', (id) => ChallengeVersion.findOneAndUpdate({ _id: id }, { title: 'x' })],
    ['findByIdAndUpdate', (id) => ChallengeVersion.findByIdAndUpdate(id, { title: 'x' })],
    ['replaceOne', (id) => ChallengeVersion.replaceOne({ _id: id }, { title: 'x' })],
    ['deleteOne', (id) => ChallengeVersion.deleteOne({ _id: id })],
    ['deleteMany', () => ChallengeVersion.deleteMany({ challengeId })],
    ['findByIdAndDelete', (id) => ChallengeVersion.findByIdAndDelete(id)],
    [
      'a filter that also allows published ones',
      () => ChallengeVersion.updateMany({ state: { $in: ['DRAFT', 'PUBLISHED'] } }, { title: 'x' }),
    ],
  ])('refuses %s unless limited to drafts', async (_label, attempt) => {
    const { id } = await published();
    await expect(attempt(id)).rejects.toThrow(/filter by state/);
    expect((await ChallengeVersion.findById(id).lean()).title).toBe('Sum');
  });

  it('refuses to re-save a loaded document, or to delete it directly', async () => {
    const { version } = await published();
    version.title = 'Changed';
    await expect(version.save()).rejects.toThrow(/save/);
    await expect(version.deleteOne()).rejects.toThrow(/filter by state/);
  });

  describe('the one change a published version allows: recording validation (P8-6)', () => {
    const unvalidated = (_id) => ({ _id, state: 'PUBLISHED', validatedAt: null });
    const record = (when) => ({ $set: { validatedAt: when } });
    const noTimestamps = { timestamps: false };
    const first = new Date('2026-05-01T10:00:00Z');

    it('records it once, changing nothing else', async () => {
      const { id } = await published();
      const before = await ChallengeVersion.findById(id).lean();
      const once = await ChallengeVersion.updateOne(unvalidated(id), record(first), noTimestamps);
      expect(once.modifiedCount).toBe(1);
      const again = await ChallengeVersion.updateOne(
        unvalidated(id),
        record(new Date()),
        noTimestamps,
      );
      expect(again.matchedCount).toBe(0);
      expect(await ChallengeVersion.findById(id).lean()).toEqual({
        ...before,
        validatedAt: first,
      });
    });

    it.each([
      [
        'another field beside it',
        (id) => [unvalidated(id), { $set: { validatedAt: first, title: 'x' } }],
      ],
      ['another field instead', (id) => [unvalidated(id), { $set: { title: 'x' } }]],
      [
        'another operator beside it',
        (id) => [unvalidated(id), { ...record(first), $unset: { tests: 1 } }],
      ],
      ['clearing it', (id) => [unvalidated(id), record(null)]],
      ['a value that isn’t a date', (id) => [unvalidated(id), record('2026-05-01')]],
      ['overwriting an earlier one', (id) => [{ _id: id, state: 'PUBLISHED' }, record(first)]],
      ['a filter for any state', (id) => [{ _id: id, validatedAt: null }, record(first)]],
    ])('refuses %s', async (_name, build) => {
      const { id } = await published();
      const before = await ChallengeVersion.findById(id).lean();
      const [filter, update] = build(id);
      await expect(ChallengeVersion.updateOne(filter, update, noTimestamps)).rejects.toThrow(
        /filter by state/,
      );
      expect(await ChallengeVersion.findById(id).lean()).toEqual(before);
    });

    it('refuses the same update by any other method, with upsert, or touching updatedAt', async () => {
      const { id } = await published();
      const filter = unvalidated(id);
      for (const attempt of [
        () => ChallengeVersion.updateMany(filter, record(first), noTimestamps),
        () => ChallengeVersion.findOneAndUpdate(filter, record(first), noTimestamps),
        () => ChallengeVersion.updateOne(filter, record(first), { ...noTimestamps, upsert: true }),
        () => ChallengeVersion.updateOne(filter, record(first)),
        () => ChallengeVersion.deleteOne(filter),
      ]) {
        await expect(attempt()).rejects.toThrow(/filter by state/);
      }
      expect((await ChallengeVersion.findById(id).lean()).validatedAt).toBeNull();
    });
  });

  it('a draft-only update matches nothing once published, and never moves a version', async () => {
    const { id } = await published();
    const result = await ChallengeVersion.updateOne({ _id: id, state: 'DRAFT' }, { title: 'x' });
    expect(result.matchedCount).toBe(0);
    await expect(
      ChallengeVersion.updateOne({ state: 'DRAFT' }, { $set: { number: 9 } }),
    ).rejects.toThrow(/Immutable/);
  });
});

describe('ChallengeTestCase model', () => {
  const testData = (over = {}) => ({
    challengeId,
    visibility: 'HIDDEN',
    input: 'secret-input',
    expectedOutput: 'secret-output',
    ...over,
  });

  it('returns the data only when asked for by name', async () => {
    await ChallengeTestCase.create(testData());
    const plain = await ChallengeTestCase.findOne().lean();
    expect(JSON.stringify(plain)).not.toContain('secret');
    const full = await ChallengeTestCase.findOne().select('+input +expectedOutput').lean();
    expect(full).toMatchObject({ input: 'secret-input', expectedOutput: 'secret-output' });
  });

  it('accepts an empty input or output', async () => {
    await ChallengeTestCase.create(testData({ input: '', expectedOutput: '' }));
  });

  it.each([
    ['updateOne', (id) => ChallengeTestCase.updateOne({ _id: id }, { input: 'x' })],
    ['updateMany', () => ChallengeTestCase.updateMany({}, { visibility: 'PUBLIC' })],
    ['findByIdAndUpdate', (id) => ChallengeTestCase.findByIdAndUpdate(id, { input: 'x' })],
    ['replaceOne', (id) => ChallengeTestCase.replaceOne({ _id: id }, testData())],
    ['findOneAndReplace', (id) => ChallengeTestCase.findOneAndReplace({ _id: id }, testData())],
  ])('is never updated: %s is refused', async (_label, attempt) => {
    const { _id } = await ChallengeTestCase.create(testData());
    await expect(attempt(_id)).rejects.toThrow(/immutable/);
  });

  it('is never re-saved', async () => {
    const record = await ChallengeTestCase.create(testData());
    record.visibility = 'PUBLIC';
    await expect(record.save()).rejects.toThrow(/immutable/);
  });
});

describe('model errors never carry hidden data', () => {
  const MARKER = 'HIDDEN-MARKER';

  it.each([
    [
      'an oversized test',
      () =>
        insertTestCase({
          challengeId,
          visibility: 'HIDDEN',
          input: MARKER.repeat(CHALLENGE_LIMITS.TEST_BYTES_MAX),
        }),
    ],
    ['a bad type', () => insertTestCase({ challengeId, visibility: 'HIDDEN', input: { MARKER } })],
    [
      'a bad version',
      () =>
        insertVersion(
          versionData({
            number: 'x',
            referenceSolution: { language: MARKER, sourceCode: MARKER },
          }),
        ),
    ],
  ])('%s', async (_label, attempt) => {
    const error = await attempt().then(
      () => null,
      (err) => err,
    );
    expect(error.message).toMatch(/failed model validation/);
    const everything = JSON.stringify(error, Object.getOwnPropertyNames(error));
    expect(everything).not.toContain(MARKER);
  });
});
