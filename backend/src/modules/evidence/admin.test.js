import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog, Challenge, EvidenceState, SkillEvidence } from '@proofwork/shared/models';
import { buildTestApp, clearDb, connectTestDb, disconnectTestDb } from '../../test/helpers.js';
import { makeAdmin } from '../../test/challenges.js';
import {
  evidenceSkills,
  graded,
  newId,
  runEvidence,
  storedChallenge,
} from '../../test/evidence.js';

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

    const all = await recalculate();
    expect(all.status).toBe(202);
    expect(all.body.data).toEqual({ marked: 2 });
    expect((await recalculate({ studentId: String(one) })).body.data).toEqual({ marked: 1 });
    expect(await SkillEvidence.find().sort('_id').lean()).toEqual(before);
    expect((await overview()).students.pending).toBe(2);

    const audit = await AuditLog.find({ action: 'EVIDENCE_RECALCULATION_REQUESTED' }).lean();
    expect(audit.map((a) => [a.role, a.details.scope, a.details.marked])).toEqual([
      ['ADMIN', 'ALL', 2],
      ['ADMIN', 'STUDENT', 1],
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
