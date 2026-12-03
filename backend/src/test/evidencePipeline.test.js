import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AuditLog,
  Evaluation,
  EvidenceState,
  Skill,
  SkillEvidence,
  Submission,
  User,
} from '@proofwork/shared/models';
import {
  findDueEvidence,
  markAllEvidenceDue,
  recalculateEvidence,
  recordRecalculationFailure,
} from '@proofwork/shared/evidence';
import {
  claimSubmission,
  releaseExpiredLeases,
  releaseSubmission,
  settleSubmission,
} from '@proofwork/shared/submissions';
import { createEvidenceRebuild } from '../modules/evidence/rebuild.service.js';
import { removeEvidenceState, removeSkillEvidence } from '../modules/evidence/evidence.deletion.js';
import { withTransaction } from '../lib/transaction.js';
import { clearDb, connectTestDb, disconnectTestDb } from './helpers.js';
import { interleave } from './interleave.js';
import { evaluationData } from './submissions.js';
import {
  evidenceSkills,
  graded,
  newId,
  queuedFor,
  runEvidence,
  settle,
  storedVersion,
} from './evidence.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
afterEach(() => vi.restoreAllMocks());

let skills;
let student;
beforeEach(async () => {
  await clearDb();
  skills = await evidenceSkills();
  student = newId();
});

const version = (over = {}) =>
  storedVersion({ skillIds: [skills.sorting._id, skills.dsa._id], ...over });
const rowFor = (skill, studentId = student) =>
  SkillEvidence.findOne({ studentId, skillId: skill._id }).lean();
const stateOf = (studentId = student) => EvidenceState.findOne({ studentId }).lean();
const later = (ms) => new Date(Date.now() + ms);

describe('marking', () => {
  it('happens in the transaction that stores the result', async () => {
    const submission = await queuedFor(student, await version());
    expect(await stateOf()).toBeNull();
    await settle(submission);
    expect(await stateOf()).toMatchObject({
      revision: 1,
      appliedRevision: 0,
      rulesVersion: 'v1',
      dueAt: expect.any(Date),
    });
    expect(await SkillEvidence.countDocuments()).toBe(0);
  });

  it('is not made by a worker whose lease has passed to another', async () => {
    const submission = await queuedFor(student, await version());
    const start = new Date();
    const stale = await claimSubmission(submission._id, { workerId: 'a', now: start });
    await releaseExpiredLeases({ now: later(10 * 60_000) });
    const result = await settleSubmission(submission._id, {
      token: stale.token,
      now: later(10 * 60_000),
      evaluation: evaluationData(),
    });
    expect(result).toBeNull();
    expect(await stateOf()).toBeNull();
    expect(await Evaluation.countDocuments()).toBe(0);
  });

  it('is never made for a platform failure', async () => {
    const submission = await queuedFor(student, await version());
    let state;
    while (state !== 'INTERNAL_ERROR') {
      const { token } = await claimSubmission(submission._id, { workerId: 'a', now: new Date() });
      state = await releaseSubmission(submission._id, { token, now: new Date(), fault: true });
    }
    expect(await stateOf()).toBeNull();
  });

  it('keeps the verdict and the mark together when the mark fails', async () => {
    const submission = await queuedFor(student, await version());
    vi.spyOn(EvidenceState, 'updateOne').mockRejectedValue(new Error('MongoDB is away'));
    await expect(settle(submission)).rejects.toThrow('MongoDB is away');
    expect((await Submission.findById(submission._id).lean()).state).toBe('PROCESSING');
    expect(await Evaluation.countDocuments()).toBe(0);
  });

  it('runs the settlement again if another made the first state just then', async () => {
    const submission = await queuedFor(student, await version());
    const original = EvidenceState.updateOne.bind(EvidenceState);
    vi.spyOn(EvidenceState, 'updateOne')
      .mockImplementationOnce(() =>
        Promise.reject(
          Object.assign(new Error('E11000'), { code: 11000, keyPattern: { studentId: 1 } }),
        ),
      )
      .mockImplementation(original);
    expect((await settle(submission)).evaluationId).toEqual(expect.any(String));
    expect(await Evaluation.countDocuments()).toBe(1);
    expect(await stateOf()).toMatchObject({ revision: 1 });
  });

  it('survives two first results of a student settling at once', async () => {
    const [one, two] = [
      await queuedFor(student, await version()),
      await queuedFor(student, await version()),
    ];
    const ids = await Promise.all([settle(one), settle(two)]);
    expect(ids.map((r) => r.evaluationId)).toEqual([expect.any(String), expect.any(String)]);
    expect(await EvidenceState.countDocuments()).toBe(1);
    expect((await stateOf()).revision).toBe(2);
  });
});

describe('recalculating', () => {
  it('stores one row per skill, traceable to the work behind it', async () => {
    const v = await version({ difficulty: 'MEDIUM' });
    const submission = await graded(student, v);
    expect(await runEvidence()).toBe(1);

    const evaluation = await Evaluation.findOne().lean();
    expect(await SkillEvidence.countDocuments({ studentId: student })).toBe(3);
    const row = await rowFor(skills.sorting);
    expect(row).toMatchObject({
      rulesVersion: 'v1',
      uniqueAssessed: 1,
      uniquePassed: 1,
      passedMediumOrHard: 1,
      level: 2,
    });
    expect(row.contributions).toMatchObject([
      {
        challengeId: v.challengeId,
        challengeVersionId: v._id,
        versionNumber: 1,
        difficulty: 'MEDIUM',
        passed: true,
        verdict: 'ACCEPTED',
        submissionId: submission._id,
        evaluationId: evaluation._id,
        completedAt: evaluation.finishedAt,
      },
    ]);
    expect(JSON.stringify(row)).not.toContain('iostream');
    expect(await stateOf()).toMatchObject({
      dueAt: null,
      appliedRevision: 1,
      calculatedAt: expect.any(Date),
      failures: 0,
    });
  });

  it('never inflates: duplicate runs and repeated passes change no count', async () => {
    const v = await version();
    await graded(student, v);
    await runEvidence();
    const before = await rowFor(skills.sorting);
    const state = await stateOf();

    expect(await runEvidence()).toBe(0);
    expect(await recalculateEvidence(state._id, { now: later(0) })).toBe(false);

    await graded(student, v);
    await graded(student, v, { verdict: 'WRONG_ANSWER' });
    await runEvidence();
    const after = await rowFor(skills.sorting);
    expect(after).toMatchObject({ uniqueAssessed: 1, uniquePassed: 1 });
    expect(after._id).toEqual(before._id);
    expect(after.contributions[0]).toMatchObject({ attempts: 3 });
    expect(after.contributions[0].submissionId).toEqual(before.contributions[0].submissionId);
  });

  it('gives the same rows when asked again for everything', async () => {
    await graded(student, await version());
    await graded(student, await version({ difficulty: 'HARD' }), { verdict: 'RUNTIME_ERROR' });
    await runEvidence();
    const facts = async () =>
      (await SkillEvidence.find().sort({ skillId: 1 }).lean()).map((row) => ({
        ...row,
        computedAt: null,
      }));
    const first = await facts();
    await EvidenceState.updateMany({}, { $set: { dueAt: new Date() } });
    await runEvidence();
    expect(await facts()).toEqual(first);
  });

  it('counts nothing from a version that was never validated', async () => {
    await graded(student, await version({ validated: false }));
    await runEvidence();
    expect(await SkillEvidence.countDocuments()).toBe(0);
    expect((await stateOf()).dueAt).toBeNull();
  });

  it('lets two workers run for one student at once', async () => {
    await graded(student, await version());
    const { _id } = await stateOf();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => recalculateEvidence(_id, { now: later(1000) })),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await SkillEvidence.countDocuments()).toBe(3);
  });

  it('is not overtaken by a result stored while it runs', async () => {
    await graded(student, await version());
    const { _id } = await stateOf();
    const second = await queuedFor(student, await version());
    const taken = await claimSubmission(second._id, { workerId: 'a', now: new Date() });

    await interleave(
      SkillEvidence,
      'deleteMany',
      () => recalculateEvidence(_id, { now: later(1000) }),
      () =>
        settleSubmission(second._id, {
          token: taken.token,
          now: new Date(),
          evaluation: evaluationData(),
        }),
    );
    // The new result is marked, whichever finished first, and nothing is lost.
    expect(await stateOf()).toMatchObject({ revision: 2, dueAt: expect.any(Date) });
    await runEvidence();
    expect(await rowFor(skills.sorting)).toMatchObject({ uniquePassed: 2 });
    expect(await stateOf()).toMatchObject({ appliedRevision: 2, dueAt: null });
  });

  it('leaves the student due when it fails, and waits longer each time', async () => {
    await graded(student, await version());
    const { _id } = await stateOf();
    vi.spyOn(SkillEvidence, 'replaceOne').mockRejectedValueOnce(
      Object.assign(new Error('quoting private things'), { name: 'MongoServerError', code: 91 }),
    );
    const now = later(1000);
    const error = await recalculateEvidence(_id, { now }).catch((e) => e);
    expect(await SkillEvidence.countDocuments()).toBe(0);
    expect((await stateOf()).dueAt).not.toBeNull();

    await recordRecalculationFailure(_id, error, { now });
    expect(await stateOf()).toMatchObject({
      failures: 1,
      dueAt: new Date(now.getTime() + 2000),
      lastError: { name: 'MongoServerError', code: '91' },
    });
    expect(JSON.stringify(await stateOf())).not.toContain('private things');
    await recordRecalculationFailure(_id, error, { now });
    expect((await stateOf()).dueAt).toEqual(new Date(now.getTime() + 4000));
    expect(await findDueEvidence({ now })).toEqual([]);

    expect(await recalculateEvidence(_id, { now: later(60_000) })).toBe(true);
    expect(await stateOf()).toMatchObject({ failures: 0, lastError: null, dueAt: null });
  });
});

describe('asking for a recalculation', () => {
  const actor = { role: 'SYSTEM' };
  const request = (options) => createEvidenceRebuild().request(actor, options);

  /** A result stored before evidence existed: no state was made for it. */
  async function oldResult(studentId = student) {
    await User.collection.insertOne({ _id: studentId, email: `${studentId}@x.test` });
    await graded(studentId, await version());
    await EvidenceState.deleteMany({ studentId });
  }

  it('backfills results stored before evidence, and is audited', async () => {
    await oldResult();
    expect(await runEvidence()).toBe(0);
    expect(await request()).toEqual({ marked: 1 });
    expect(await request()).toEqual({ marked: 1 });
    await runEvidence();
    expect(await rowFor(skills.sorting)).toMatchObject({ uniquePassed: 1 });
    const entry = await AuditLog.findOne().lean();
    expect(entry).toMatchObject({
      action: 'EVIDENCE_RECALCULATION_REQUESTED',
      role: 'SYSTEM',
      details: { scope: 'ALL', marked: 1, rulesVersion: 'v1' },
    });
  });

  it('can name one student; a student without results is refused', async () => {
    await oldResult();
    expect(await request({ studentId: newId() })).toBeNull();
    expect(await request({ studentId: student })).toEqual({ marked: 1 });
    expect(await AuditLog.findOne().lean()).toMatchObject({
      targetType: 'STUDENT',
      targetId: student,
      details: { scope: 'STUDENT' },
    });
  });

  it('is the only thing that moves a student to the active rules', async () => {
    await oldResult();
    await request();
    await EvidenceState.updateOne({ studentId: student }, { $set: { rulesVersion: 'v0' } });
    await graded(student, await version());
    expect((await stateOf()).rulesVersion).toBe('v0'); // a new result keeps it
    await request();
    expect((await stateOf()).rulesVersion).toBe('v1');
  });

  it('creates nothing for a deleted account', async () => {
    await graded(student, await version()); // no user document exists
    await EvidenceState.deleteMany({});
    expect(await request()).toEqual({ marked: 0 });
    expect(await EvidenceState.countDocuments()).toBe(0);
  });
});

describe('against account deletion', () => {
  const erase = () =>
    withTransaction(async (session) => {
      const context = { userId: student, session };
      await removeSkillEvidence(context);
      await removeEvidenceState(context);
      await Submission.deleteMany({ studentId: student }, { session });
      await Evaluation.deleteMany({ studentId: student }, { session });
    });
  const nothingLeft = async () => {
    expect(await SkillEvidence.countDocuments()).toBe(0);
    expect(await EvidenceState.countDocuments()).toBe(0);
  };

  it.each(['replaceOne', 'deleteMany'])(
    'leaves nothing when it overlaps a recalculation (at %s)',
    async (method) => {
      await graded(student, await version());
      const { _id } = await stateOf();
      await interleave(
        SkillEvidence,
        method,
        () => recalculateEvidence(_id, { now: later(1000) }),
        erase,
      );
      await nothingLeft();
    },
  );

  it('does nothing when the account went first', async () => {
    await graded(student, await version());
    const { _id } = await stateOf();
    await erase();
    expect(await recalculateEvidence(_id, { now: later(1000) })).toBe(false);
    await nothingLeft();
  });

  it('leaves nothing when a result is being settled', async () => {
    const submission = await queuedFor(student, await version());
    const { token } = await claimSubmission(submission._id, { workerId: 'a', now: new Date() });
    await interleave(
      Evaluation,
      'create',
      () =>
        settleSubmission(submission._id, {
          token,
          now: new Date(),
          evaluation: evaluationData(),
        }),
      erase,
    );
    await nothingLeft();
    expect(await Submission.countDocuments()).toBe(0);
  });
});

describe('against changes made elsewhere', () => {
  it('counts a retirement that happens while a recalculation runs', async () => {
    await graded(student, await version(), { now: new Date('2026-05-02T00:00:00Z') });
    const { _id } = await stateOf();
    const retire = () =>
      Skill.updateOne(
        { _id: skills.sorting._id },
        { status: 'INACTIVE', retiredAt: new Date('2026-05-01T00:00:00Z') },
      ).then(() => markAllEvidenceDue({ now: new Date() }));

    await interleave(
      SkillEvidence,
      'replaceOne',
      () => recalculateEvidence(_id, { now: later(1000) }),
      retire,
    );
    await runEvidence();
    // The work was sent after the retirement, so it is no evidence for that skill.
    expect(await rowFor(skills.sorting)).toBeNull();
    expect(await rowFor(skills.dsa)).not.toBeNull();
  });

  it('creates nothing for an account deleted while a recalculation is being asked for', async () => {
    await User.collection.insertOne({ _id: student, email: 'race@x.test', dataVersion: 0 });
    await graded(student, await version());
    await EvidenceState.deleteMany({});
    const erase = () =>
      withTransaction(async (session) => {
        await removeEvidenceState({ userId: student, session });
        await Submission.deleteMany({ studentId: student }, { session });
        await User.deleteOne({ _id: student }, { session });
      });

    await interleave(
      EvidenceState,
      'updateOne',
      () => createEvidenceRebuild().request({ role: 'SYSTEM' }, { studentId: student }),
      erase,
    );
    expect(await User.countDocuments()).toBe(0);
    expect(await EvidenceState.countDocuments()).toBe(0);
  });

  it('leaves no audit reference to an account deleted as the request is recorded', async () => {
    await User.collection.insertOne({ _id: student, email: 'audit@x.test', dataVersion: 0 });
    await graded(student, await version());
    // What account deletion does to these three collections.
    const erase = () =>
      withTransaction(async (session) => {
        await removeEvidenceState({ userId: student, session });
        await AuditLog.updateMany(
          { targetType: 'STUDENT', targetId: student },
          { $unset: { targetId: 1 } },
          { session },
        );
        await User.deleteOne({ _id: student }, { session });
      });

    await interleave(
      AuditLog,
      'create',
      () => createEvidenceRebuild().request({ role: 'SYSTEM' }, { studentId: student }),
      erase,
    );
    expect(await User.countDocuments()).toBe(0);
    expect(await AuditLog.countDocuments({ targetId: student })).toBe(0);
  });
});
