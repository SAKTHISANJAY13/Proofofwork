import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AuditLog,
  Challenge,
  EvidenceRebuild,
  EvidenceState,
  SkillEvidence,
} from '@proofwork/shared/models';
import { buildTestApp, clearDb, connectTestDb, disconnectTestDb } from '../../test/helpers.js';
import { makeAdmin } from '../../test/challenges.js';
import {
  evidenceSkills,
  graded,
  newId,
  runEvidence,
  storedChallenge,
} from '../../test/evidence.js';
import { forgetRebuildCursor, runRebuildBatch } from '@proofwork/shared/evidence';
import mongoose from 'mongoose';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

let skills;
let admin;
let challenges;
beforeEach(async () => {
  await clearDb();
  skills = await evidenceSkills();
  admin = (await makeAdmin(buildTestApp())).client;
  challenges = [];
  for (let i = 0; i < 4; i += 1) {
    challenges.push(await storedChallenge({ skillIds: [skills.sorting._id] }));
  }
});

const overview = async () => (await admin.get('/api/admin/evidence')).body.data;
const recalculate = (body = {}) => admin.post('/api/admin/evidence/recalculate', body);
const impact = (id) => admin.get(`/api/admin/evidence/challenges/${id}/archive-impact`);

describe('GET /api/admin/evidence', () => {
  it('counts what is waiting, failing and out of date, naming no student', async () => {
    const student = newId();
    await graded(student, challenges[0]);
    expect((await overview()).students).toEqual({
      total: 1,
      pending: 1,
      failing: 0,
      outdatedRules: 0,
    });
    await EvidenceState.updateOne({ studentId: student }, { failures: 1, rulesVersion: 'v0' });
    const res = await admin.get('/api/admin/evidence');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toMatchObject({
      rulesVersion: 'v1',
      students: { total: 1, pending: 1, failing: 1, outdatedRules: 1 },
      oldestPendingAt: expect.any(String),
      requiredAvailable: 4,
    });
    expect(res.body.data.availability).toContainEqual({
      name: 'sorting',
      slug: 'sorting',
      available: 4,
    });
    expect(res.body.data.availability.map((a) => a.slug)).not.toContain('react');
    expect(res.text).not.toContain(String(student));
  });

  it('warns which skills archiving would leave short, only when it would', async () => {
    const [first] = challenges;
    expect((await impact(first.challengeId)).body.data).toEqual({
      requiredAvailable: 4,
      skills: ['cpp', 'sorting'],
    });
    await storedChallenge({ skillIds: [skills.sorting._id] });
    expect((await impact(first.challengeId)).body.data.skills).toEqual([]);
    await Challenge.collection.updateOne(
      { _id: first.challengeId },
      { $set: { status: 'ARCHIVED' } },
    );
    expect((await impact(first.challengeId)).body.data.skills).toEqual([]);
    expect((await impact(newId())).status).toBe(404);
  });
});

describe('POST /api/admin/evidence/recalculate', () => {
  it('only marks students as due, repeatably, and records who asked', async () => {
    const [one, two] = [newId(), newId()];
    // lockUser needs real accounts.
    const { User } = await import('@proofwork/shared/models');
    await User.collection.insertMany(
      [one, two].map((_id) => ({ _id, email: `${_id}@example.com`, role: 'STUDENT' })),
    );
    await graded(one, challenges[0]);
    await graded(two, challenges[0]);
    await runEvidence();
    const before = await SkillEvidence.find().sort('_id').lean();

    expect((await recalculate({ studentId: String(one) })).body.data).toEqual({ marked: 1 });
    expect(await SkillEvidence.find().sort('_id').lean()).toEqual(before);
    expect((await overview()).students.pending).toBe(1);

    const all = await recalculate();
    expect(all.status).toBe(202);
    expect(all.body.data.rebuild).toMatchObject({ status: 'PENDING', total: 2, marked: 0 });
    // Nothing happens in the request, and a second one is refused while it waits.
    expect((await overview()).students.pending).toBe(1);
    expect((await recalculate()).status).toBe(409);

    const clock = () => new Date();
    expect(await runRebuildBatch({ now: clock })).toEqual({ done: true, marked: 2, failed: 0 });
    expect(await SkillEvidence.find().sort('_id').lean()).toEqual(before);
    const { students, rebuild } = await overview();
    expect(students.pending).toBe(2);
    expect(rebuild).toMatchObject({ status: 'COMPLETED', total: 2, marked: 2, failed: 0 });
    expect(await runRebuildBatch({ now: clock })).toBeNull();

    const audit = await AuditLog.find({ action: 'EVIDENCE_RECALCULATION_REQUESTED' }).lean();
    expect(audit.map((a) => [a.role, a.details.scope, a.details.marked])).toEqual([
      ['ADMIN', 'STUDENT', 1],
      ['ADMIN', 'ALL', undefined],
    ]);
    expect(audit.every((a) => a.actorId)).toBe(true);
  });

  it('takes no status, count or rules version, and refuses an unknown student', async () => {
    for (const body of [{ status: 'DEMONSTRATED' }, { rulesVersion: 'v1' }, { studentId: 'x' }]) {
      expect((await recalculate(body)).status).toBe(400);
    }
    expect((await recalculate({ studentId: String(newId()) })).status).toBe(404);
    expect(await EvidenceState.countDocuments()).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'EVIDENCE_RECALCULATION_REQUESTED' })).toBe(0);
  });
});

describe('recalculating everyone', () => {
  const students = async (count) => {
    const { User } = await import('@proofwork/shared/models');
    const ids = Array.from({ length: count }, () => newId()).sort();
    await User.collection.insertMany(
      ids.map((_id) => ({ _id, email: `${_id}@example.com`, role: 'STUDENT' })),
    );
    await EvidenceState.collection.insertMany(
      ids.map((studentId) => ({ studentId, revision: 1, rulesVersion: 'v0', dueAt: null })),
    );
    return ids;
  };
  const now = () => new Date();
  const job = () => EvidenceRebuild.findOne().lean();
  const outdated = () => EvidenceState.countDocuments({ rulesVersion: 'v0' });

  it('works in batches, resumes where it stopped and names no one when finished', async () => {
    const ids = await students(5);
    await recalculate();
    expect(await runRebuildBatch({ now, batch: 2 })).toMatchObject({ done: false, marked: 2 });
    expect(String((await job()).cursor)).toBe(String(ids[1]));
    expect((await job()).status).toBe('RUNNING');
    expect(await outdated()).toBe(3);
    // A stop part-way saves nothing: the batch is done again.
    let seen = 0;
    expect(await runRebuildBatch({ now, batch: 2, stopping: () => (seen += 1) > 1 })).toBeNull();
    expect((await job()).marked).toBe(2);
    await runRebuildBatch({ now, batch: 2 });
    await runRebuildBatch({ now, batch: 2 });
    expect(await job()).toMatchObject({ status: 'COMPLETED', marked: 5, cursor: null });
    expect((await job()).open).toBeUndefined();
    expect(await outdated()).toBe(0);
  });

  it('counts and skips a student it can’t mark', async () => {
    const ids = await students(3);
    await recalculate();
    const mark = async (id) => {
      if (String(id) === String(ids[1])) throw new Error('boom');
      return true;
    };
    expect(await runRebuildBatch({ now, mark })).toEqual({ done: true, marked: 2, failed: 1 });
    expect(await job()).toMatchObject({ status: 'COMPLETED', failed: 1 });
    // Finished, so another may be asked for.
    expect((await recalculate()).status).toBe(202);
  });

  it('counts a batch once when two workers do it together', async () => {
    await students(4);
    await recalculate();
    const results = await Promise.all([
      runRebuildBatch({ now, batch: 4 }),
      runRebuildBatch({ now, batch: 4 }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await job()).marked).toBe(4);
  });

  it('allows only one unfinished request, even at the same moment', async () => {
    await students(1);
    const answers = await Promise.all([recalculate(), recalculate()]);
    expect(answers.map((a) => a.status).sort()).toEqual([202, 409]);
    expect(await EvidenceRebuild.countDocuments()).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'EVIDENCE_RECALCULATION_REQUESTED' })).toBe(1);
  });

  it('starts over, naming no one, when the account it stands at is deleted', async () => {
    const [first] = await students(3);
    await recalculate();
    await runRebuildBatch({ now, batch: 1 });
    await mongoose.connection.transaction((session) => forgetRebuildCursor(first, { session }));
    expect(await job()).toMatchObject({ cursor: null, marked: 0 });
    expect(JSON.stringify(await job())).not.toContain(String(first));
  });
});
