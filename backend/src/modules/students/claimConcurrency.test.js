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
import { createAccountDeletionService } from '../users/accountDeletion.service.js';
import { createStudentsService } from './students.service.js';
import { reconcileClaimCounts } from './claimCounts.js';

/**
 * Concurrency tests run against a real MongoDB replica set (mongodb-memory-server,
 * MongoDB 7.0.48), with real multi-document transactions and write conflicts.
 */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

const SKILLS_URL = '/api/students/me/skills';
const service = createStudentsService();

async function makeSkills(n, prefix = 'Skill') {
  return Skill.create(
    Array.from({ length: n }, (_, i) => ({
      name: `${prefix} ${i}`,
      kind: 'CLAIM_ONLY',
      category: 'Tools',
    })),
  );
}

async function state(email) {
  const user = await User.findOne({ email }).lean();
  const profile = await StudentProfile.findOne({ userId: user._id }).lean();
  const claims = await StudentSkill.countDocuments({ studentId: user._id });
  return { user, counter: profile?.claimedSkillsCount ?? 0, claims };
}

describe('30-claim limit under concurrency', () => {
  it('starting at 29 claims, several distinct simultaneous claims: exactly one succeeds (3 rounds)', async () => {
    for (let round = 0; round < 3; round += 1) {
      const ctx = buildTestApp();
      const email = `round${round}@example.com`;
      const client = await signUp(ctx, { email });
      const skills = await makeSkills(35, `R${round}`);
      for (const s of skills.slice(0, 29))
        expect((await client.post(SKILLS_URL, { skillId: String(s._id) })).status).toBe(201);

      const results = await Promise.all(
        skills.slice(29).map((s) => client.post(SKILLS_URL, { skillId: String(s._id) })),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409, 409, 409, 409, 409]);
      expect(
        results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'CLAIM_LIMIT'),
      ).toBe(true);

      const { counter, claims } = await state(email);
      expect(claims).toBe(30);
      expect(counter).toBe(30);
    }
  });

  it('many distinct simultaneous claims from zero: all succeed and the counter matches exactly', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'burst@example.com' });
    const skills = await makeSkills(12);
    const results = await Promise.all(
      skills.map((s) => client.post(SKILLS_URL, { skillId: String(s._id) })),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(await state('burst@example.com')).toMatchObject({ counter: 12, claims: 12 });
  });

  it('simultaneous duplicate claims never inflate the counter', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'dup@example.com' });
    const [skill] = await makeSkills(1);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => client.post(SKILLS_URL, { skillId: String(skill._id) })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(await state('dup@example.com')).toMatchObject({ counter: 1, claims: 1 });
  });

  it('at the limit, even a duplicate of an existing claim changes nothing', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'full@example.com' });
    const skills = await makeSkills(30);
    for (const s of skills) await client.post(SKILLS_URL, { skillId: String(s._id) });
    expect((await client.post(SKILLS_URL, { skillId: String(skills[0]._id) })).status).toBe(409);
    expect(await state('full@example.com')).toMatchObject({ counter: 30, claims: 30 });
  });
});

describe('removing claims', () => {
  it('decrements exactly once, even when the same removal is sent several times at once', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'rm@example.com' });
    const skills = await makeSkills(3);
    for (const s of skills) await client.post(SKILLS_URL, { skillId: String(s._id) });
    const results = await Promise.all(
      Array.from({ length: 4 }, () => client.del(`${SKILLS_URL}/${skills[0]._id}`)),
    );
    expect(results.map((r) => r.status).sort()).toEqual([204, 404, 404, 404]);
    expect(await state('rm@example.com')).toMatchObject({ counter: 2, claims: 2 });
  });

  it('a mixed storm of claims and removals keeps counter == records', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'mix@example.com' });
    const skills = await makeSkills(20);
    for (const s of skills.slice(0, 10)) await client.post(SKILLS_URL, { skillId: String(s._id) });
    await Promise.all([
      ...skills.slice(0, 10).map((s) => client.del(`${SKILLS_URL}/${s._id}`)),
      ...skills.slice(5, 20).map((s) => client.post(SKILLS_URL, { skillId: String(s._id) })),
    ]);
    const { counter, claims } = await state('mix@example.com');
    expect(counter).toBe(claims);
    expect(claims).toBeLessThanOrEqual(30);
  });

  it('after removing one at the limit, exactly one new claim fits again', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'refill@example.com' });
    const skills = await makeSkills(33);
    for (const s of skills.slice(0, 30)) await client.post(SKILLS_URL, { skillId: String(s._id) });
    await client.del(`${SKILLS_URL}/${skills[0]._id}`);
    const results = await Promise.all(
      skills.slice(30).map((s) => client.post(SKILLS_URL, { skillId: String(s._id) })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await state('refill@example.com')).toMatchObject({ counter: 30, claims: 30 });
  });
});

describe('rollback: counter and records commit together or not at all', () => {
  it('if inserting the claim fails, the increment is rolled back', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'rb1@example.com' });
    const [a, b] = await makeSkills(2);
    await client.post(SKILLS_URL, { skillId: String(a._id) });
    vi.spyOn(StudentSkill, 'create').mockRejectedValueOnce(new Error('simulated insert failure'));
    expect((await client.post(SKILLS_URL, { skillId: String(b._id) })).status).toBe(500);
    expect(await state('rb1@example.com')).toMatchObject({ counter: 1, claims: 1 });
  });

  it('if the decrement fails, the claim is not removed', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'rb2@example.com' });
    const [a] = await makeSkills(1);
    await client.post(SKILLS_URL, { skillId: String(a._id) });
    vi.spyOn(StudentProfile, 'updateOne').mockRejectedValueOnce(
      new Error('simulated decrement failure'),
    );
    expect((await client.del(`${SKILLS_URL}/${a._id}`)).status).toBe(500);
    expect(await state('rb2@example.com')).toMatchObject({ counter: 1, claims: 1 });
  });
});

describe('reconcileClaimCounts (migration / safety net)', () => {
  it('fixes drifted counters and creates missing profiles, without touching claims', async () => {
    const ctx = buildTestApp();
    await signUp(ctx, { email: 'drift@example.com' });
    const user = await User.findOne({ email: 'drift@example.com' }).lean();
    const skills = await makeSkills(3);
    await StudentSkill.create(skills.map((s) => ({ studentId: user._id, skillId: s._id })));
    const orphanStudent = new mongoose.Types.ObjectId();
    await StudentSkill.create({ studentId: orphanStudent, skillId: skills[0]._id });
    await StudentProfile.create({ userId: user._id, claimedSkillsCount: 7 });

    expect(await reconcileClaimCounts()).toEqual({ checked: 2, fixed: 2 });
    expect((await StudentProfile.findOne({ userId: user._id }).lean()).claimedSkillsCount).toBe(3);
    expect(
      (await StudentProfile.findOne({ userId: orphanStudent }).lean()).claimedSkillsCount,
    ).toBe(1);
    expect(await reconcileClaimCounts()).toEqual({ checked: 2, fixed: 0 });
    expect(await StudentSkill.countDocuments()).toBe(4);
  });
});

describe('account deletion vs. concurrent writes (no partial student data)', () => {
  it('writes for an account that no longer exists are refused and create nothing', async () => {
    const userId = new mongoose.Types.ObjectId();
    const [skill] = await makeSkills(1);
    await expect(service.claimSkill(userId, skill._id)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    await expect(service.updateOwnProfile(userId, { headline: 'ghost' })).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    await expect(service.setDiscoverable(userId, false)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(await StudentProfile.countDocuments()).toBe(0);
    expect(await StudentSkill.countDocuments()).toBe(0);
  });

  it('suspended accounts cannot write student data either', async () => {
    const ctx = buildTestApp();
    await signUp(ctx, { email: 'susp@example.com' });
    await User.updateOne({ email: 'susp@example.com' }, { status: 'SUSPENDED' });
    const { _id } = await User.findOne({ email: 'susp@example.com' }).lean();
    await expect(service.updateOwnProfile(_id, { headline: 'x' })).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(await StudentProfile.countDocuments()).toBe(0);
  });

  it('deletion racing with claims, profile edits and link creation never leaves data behind (5 rounds)', async () => {
    const deletion = createAccountDeletionService({ clock: { now: () => new Date() } });
    for (let round = 0; round < 5; round += 1) {
      const ctx = buildTestApp();
      const email = `race${round}@example.com`;
      await signUp(ctx, { email });
      const { _id: userId } = await User.findOne({ email }).lean();
      const skills = await makeSkills(6, `Race${round}`);

      await Promise.allSettled([
        ...skills.map((s) => service.claimSkill(userId, s._id)),
        service.updateOwnProfile(userId, { headline: `round ${round}` }),
        service.createPublicLink(userId),
        service.setDiscoverable(userId, true),
        deletion.deleteAccount(userId, { password: 'correct horse battery staple' }),
      ]);

      expect(await User.exists({ _id: userId })).toBeNull();
      expect(await StudentProfile.countDocuments({ userId })).toBe(0);
      expect(await StudentSkill.countDocuments({ studentId: userId })).toBe(0);
    }
  });
});
