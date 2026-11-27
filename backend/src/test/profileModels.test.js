import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { Skill, StudentProfile, StudentSkill } from '@proofwork/shared/models';
import { clearDb, connectTestDb, disconnectTestDb } from './helpers.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const skill = (over = {}) => ({
  name: 'Dynamic Programming',
  kind: 'TOPIC',
  category: 'Algorithms & Data Structures',
  ...over,
});
const oid = () => new mongoose.Types.ObjectId();

describe('Skill model', () => {
  it('derives nameKey, aliasKeys and slug', async () => {
    const s = await Skill.create(skill({ aliases: [' DP ', 'dp', 'Memoization'] }));
    expect(s).toMatchObject({
      nameKey: 'dynamic programming',
      slug: 'dynamic-programming',
      status: 'ACTIVE',
    });
    expect(s.aliasKeys).toEqual(['dp', 'memoization']);
    expect(s.assessable).toBe(true);
  });

  it('blocks duplicates that differ only by case or whitespace', async () => {
    await Skill.create(skill());
    await expect(
      Skill.create(skill({ name: '  dynamic   PROGRAMMING ', slug: 'dp-2' })),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('slug is unique, well-formed and immutable', async () => {
    const s = await Skill.create(skill());
    await expect(
      Skill.create(skill({ name: 'Other', slug: 'dynamic-programming' })),
    ).rejects.toMatchObject({ code: 11000 });
    await expect(Skill.create(skill({ name: 'Bad', slug: 'Bad Slug!' }))).rejects.toThrow(/slug/);
    s.slug = 'renamed';
    await s.save();
    expect((await Skill.findById(s._id).lean()).slug).toBe('dynamic-programming');
  });

  it('languageKey is unique when present, optional otherwise', async () => {
    await Skill.create(
      skill({ name: 'C++', kind: 'LANGUAGE', category: 'Languages', languageKey: 'cpp17' }),
    );
    await Skill.create(skill({ name: 'Java', kind: 'CLAIM_ONLY', category: 'Languages' }));
    await Skill.create(skill({ name: 'Python', kind: 'CLAIM_ONLY', category: 'Languages' }));
    await expect(
      Skill.create(
        skill({ name: 'C++ again', kind: 'LANGUAGE', category: 'Languages', languageKey: 'cpp17' }),
      ),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('rejects unknown categories, kinds and statuses', async () => {
    await expect(Skill.create(skill({ category: 'Cooking' }))).rejects.toThrow(/category/);
    await expect(Skill.create(skill({ kind: 'EXPERT' }))).rejects.toThrow(/kind/);
    await expect(Skill.create(skill({ status: 'DEPRECATED' }))).rejects.toThrow(/status/);
  });

  it('CLAIM_ONLY skills are not assessable', async () => {
    expect(
      (await Skill.create(skill({ name: 'Git', kind: 'CLAIM_ONLY', category: 'Tools' })))
        .assessable,
    ).toBe(false);
  });
});

describe('StudentSkill model', () => {
  it('a student can claim a skill only once', async () => {
    const studentId = oid();
    const skillId = oid();
    await StudentSkill.create({ studentId, skillId });
    await expect(StudentSkill.create({ studentId, skillId })).rejects.toMatchObject({
      code: 11000,
    });
    await StudentSkill.create({ studentId: oid(), skillId }); // another student: fine
  });

  it('has no status field: a claim is never evidence', async () => {
    const c = await StudentSkill.create({
      studentId: oid(),
      skillId: oid(),
      status: 'DEMONSTRATED',
    });
    expect((await StudentSkill.findById(c._id).lean()).status).toBeUndefined();
  });
});

describe('StudentProfile model', () => {
  it('one profile per user', async () => {
    const userId = oid();
    await StudentProfile.create({ userId });
    await expect(StudentProfile.create({ userId })).rejects.toMatchObject({ code: 11000 });
  });

  it('defaults: not discoverable, no public link, empty fields', async () => {
    const p = await StudentProfile.create({ userId: oid() });
    expect(p.visibility.discoverable).toBe(false);
    expect(p.publicLink).toBeNull();
    expect(p.education).toBeNull();
  });

  it('derives normalized education keys for later filtering (R6)', async () => {
    const p = await StudentProfile.create({
      userId: oid(),
      education: {
        institution: '  Anna   University ',
        degree: 'B.E.',
        fieldOfStudy: 'CSE',
        graduationYear: 2027,
      },
    });
    expect(p.educationKeys).toEqual({ institution: 'anna university', degree: 'b.e.' });
  });

  it('public link token hashes are unique, and many profiles can have no link', async () => {
    await StudentProfile.create({ userId: oid() });
    await StudentProfile.create({ userId: oid() });
    const link = { tokenHash: 'a'.repeat(64), createdAt: new Date() };
    await StudentProfile.create({ userId: oid(), publicLink: link });
    await expect(StudentProfile.create({ userId: oid(), publicLink: link })).rejects.toMatchObject({
      code: 11000,
    });
  });
});
