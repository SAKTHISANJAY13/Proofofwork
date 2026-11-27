import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { Skill, StudentProfile, StudentSkill, User } from '@proofwork/shared/models';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  disconnectTestDb,
  signUp,
} from '../../test/helpers.js';
import { SKILLS } from '../../scripts/seed/skills.data.js';
import { seedSkills } from '../skills/seedSkills.js';
import { createStudentsService } from './students.service.js';

/**
 * A skill being retired at the same moment someone claims it.
 *
 * Invariant: a claim of a skill must never COMMIT after that skill's retirement has
 * committed. Commit order is read from the database's change stream, which lists
 * writes (including transactions) in the order they committed.
 */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

const service = createStudentsService();
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const makeSkill = (name) => Skill.create({ name, kind: 'CLAIM_ONLY', category: 'Tools' });

function makeStudents(n, prefix = 's') {
  return User.create(
    Array.from({ length: n }, (_, i) => ({
      email: `${prefix}${i}@example.com`,
      passwordHash: 'unused',
      fullName: `Student ${i}`,
      role: 'STUDENT',
    })),
  );
}

/** Retire a skill the way any writer would: by updating its document. */
const retire = (skillId) =>
  Skill.collection.updateOne({ _id: skillId }, { $set: { status: 'INACTIVE' } });

/** A point in the database's history to read commits from. */
const now = async () => (await mongoose.connection.db.command({ ping: 1 })).operationTime;

/** For one skill: how many claims committed before and after its retirement. */
async function commitOrder(since, skillId) {
  const db = mongoose.connection.db;
  const marker = new mongoose.Types.ObjectId();
  await db.collection('markers').insertOne({ _id: marker });
  const stream = db.watch([], { startAtOperationTime: since });
  const order = { before: 0, after: 0, retired: false };
  try {
    for (;;) {
      const event = await stream.next();
      const coll = event.ns?.coll;
      if (coll === 'markers' && event.documentKey._id.equals(marker)) return order;
      if (
        coll === 'skills' &&
        event.documentKey._id.equals(skillId) &&
        event.updateDescription?.updatedFields?.status === 'INACTIVE'
      ) {
        order.retired = true;
      }
      if (
        coll === 'studentskills' &&
        event.operationType === 'insert' &&
        event.fullDocument.skillId.equals(skillId)
      ) {
        order[order.retired ? 'after' : 'before'] += 1;
      }
    }
  } finally {
    await stream.close();
  }
}

/** No claim record and no counter left behind. */
async function expectNothingClaimed(userId) {
  expect(await StudentSkill.countDocuments({ studentId: userId })).toBe(0);
  const profile = await StudentProfile.findOne({ userId }).lean();
  expect(profile?.claimedSkillsCount ?? 0).toBe(0);
}

describe('retirement racing a claim (forced interleavings)', () => {
  it('retired right after the active check, before the transaction: refused', async () => {
    const [student] = await makeStudents(1);
    const skill = await makeSkill('Racing Skill');
    const findById = Skill.findById.bind(Skill);
    vi.spyOn(Skill, 'findById').mockImplementationOnce((id) => ({
      lean: async () => {
        const seenActive = await findById(id).lean();
        await retire(skill._id); // commits between the check and the claim
        return seenActive;
      },
    }));
    const since = await now();

    await expect(service.claimSkill(student._id, skill._id)).rejects.toMatchObject({
      code: 'SKILL_INACTIVE',
      status: 409,
    });
    await expectNothingClaimed(student._id);
    expect(await commitOrder(since, skill._id)).toEqual({ before: 0, after: 0, retired: true });
  });

  it('retired in the middle of the transaction, after the claim insert: refused and rolled back', async () => {
    const [student] = await makeStudents(1);
    const skill = await makeSkill('Racing Skill');
    const create = StudentSkill.create.bind(StudentSkill);
    let retiring;
    vi.spyOn(StudentSkill, 'create').mockImplementationOnce(async (...args) => {
      const inserted = await create(...args);
      retiring = retire(skill._id);
      await Promise.race([retiring, delay(500)]); // never hang if the write has to wait
      return inserted;
    });
    const since = await now();

    const outcome = await service.claimSkill(student._id, skill._id).then(
      () => 'claimed',
      (err) => err.code,
    );
    await retiring;

    expect(await commitOrder(since, skill._id)).toMatchObject({ after: 0, retired: true });
    expect(outcome).toBe('SKILL_INACTIVE');
    await expectNothingClaimed(student._id);
  });

  it('once the claim holds the skill, retirement waits: the claim commits first', async () => {
    const [student] = await makeStudents(1);
    const skill = await makeSkill('Racing Skill');
    const updateOne = Skill.updateOne.bind(Skill);
    let retiring;
    let statusWhileClaimOpen;
    vi.spyOn(Skill, 'updateOne').mockImplementationOnce(async (...args) => {
      const guarded = await updateOne(...args); // the claim now holds the skill document
      retiring = retire(skill._id);
      await delay(200);
      statusWhileClaimOpen = (await Skill.collection.findOne({ _id: skill._id })).status;
      return guarded;
    });
    const since = await now();

    const claim = await service.claimSkill(student._id, skill._id);
    await retiring;

    expect(claim.evidenceStatus).toBe('CLAIMED');
    expect(statusWhileClaimOpen).toBe('ACTIVE'); // the retirement had not got through
    expect(await commitOrder(since, skill._id)).toEqual({ before: 1, after: 0, retired: true });
    // The claim made before retirement stays intact and readable (P4-3).
    const [listed] = await service.listClaims(student._id);
    expect(listed.skill).toMatchObject({ name: 'Racing Skill', active: false });
  });

  it('through the API the refused claim is a 409 SKILL_INACTIVE', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'api@example.com' });
    const skill = await makeSkill('Racing Skill');
    const findById = Skill.findById.bind(Skill);
    vi.spyOn(Skill, 'findById').mockImplementationOnce((id) => ({
      lean: async () => {
        const seenActive = await findById(id).lean();
        await retire(skill._id);
        return seenActive;
      },
    }));
    const res = await client.post('/api/students/me/skills', { skillId: String(skill._id) });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SKILL_INACTIVE');
    expect(await StudentSkill.countDocuments()).toBe(0);
  });
});

describe('retirement racing many claims (unforced concurrency)', () => {
  it('no claim ever commits after the retirement (20 rounds of 12 students)', async () => {
    const students = await makeStudents(12);
    const totals = { claimed: 0, refused: 0, after: 0 };
    for (let round = 0; round < 20; round += 1) {
      const skill = await makeSkill(`Round ${round}`);
      const since = await now();
      const claims = students.map((s) => service.claimSkill(s._id, skill._id));
      const retirement = delay(round % 10).then(() => retire(skill._id));
      const results = await Promise.allSettled(claims);
      await retirement;

      const claimed = results.filter((r) => r.status === 'fulfilled').length;
      for (const r of results.filter((x) => x.status === 'rejected')) {
        expect(r.reason.code, r.reason.message).toBe('SKILL_INACTIVE');
      }
      const order = await commitOrder(since, skill._id);
      expect(await StudentSkill.countDocuments({ skillId: skill._id })).toBe(claimed);
      totals.claimed += claimed;
      totals.refused += students.length - claimed;
      totals.after += order.after;
    }
    if (process.env.RACE_REPORT) {
      (await import('node:fs')).writeFileSync(process.env.RACE_REPORT, JSON.stringify(totals));
    }
    expect(totals.after).toBe(0);
    // Counters still match the records for every student.
    for (const s of students) {
      const records = await StudentSkill.countDocuments({ studentId: s._id });
      const profile = await StudentProfile.findOne({ userId: s._id }).lean();
      expect(profile?.claimedSkillsCount ?? 0).toBe(records);
    }
  }, 60_000);

  it('retiring through the seed file while claims run keeps the same guarantee', async () => {
    await seedSkills(SKILLS);
    const git = await Skill.findOne({ slug: 'git' });
    const students = await makeStudents(30, 'seed');
    const since = await now();
    const claims = students.map((s) => service.claimSkill(s._id, git._id));
    // The retired skill comes first in the file, so its write overlaps the claims.
    const retired = { ...SKILLS.find((s) => s.slug === 'git'), status: 'INACTIVE' };
    const reseed = seedSkills([retired, ...SKILLS.filter((s) => s.slug !== 'git')]);
    const results = await Promise.allSettled(claims);
    await reseed;

    const claimed = results.filter((r) => r.status === 'fulfilled').length;
    expect(await commitOrder(since, git._id)).toEqual({ before: claimed, after: 0, retired: true });
    expect(await StudentSkill.countDocuments({ skillId: git._id })).toBe(claimed);
  }, 60_000);
});

describe('a popular skill claimed by many students at once', () => {
  it('every claim succeeds, counters are exact, and the skill is not visibly changed', async () => {
    await seedSkills(SKILLS);
    const cpp = await Skill.findOne({ slug: 'cpp' }).lean();
    const students = await makeStudents(60, 'hot');

    const results = await Promise.allSettled(
      students.map((s) => service.claimSkill(s._id, cpp._id)),
    );

    expect(results.filter((r) => r.status === 'rejected').map((r) => r.reason.message)).toEqual([]);
    expect(await StudentSkill.countDocuments({ skillId: cpp._id })).toBe(60);
    expect(await StudentProfile.countDocuments({ claimedSkillsCount: 1 })).toBe(60);
    const after = await Skill.findOne({ slug: 'cpp' }).lean();
    expect(after.updatedAt).toEqual(cpp.updatedAt);
    expect(after.status).toBe('ACTIVE');
    expect((await seedSkills(SKILLS)).updated).toEqual([]); // reseeding sees no change
  }, 60_000);
});
