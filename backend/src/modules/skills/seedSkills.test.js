import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { Challenge, EvidenceState, Skill, StudentSkill } from '@proofwork/shared/models';
import { clearDb, connectTestDb, disconnectTestDb } from '../../test/helpers.js';
import { newId, storedVersion } from '../../test/evidence.js';
import { SKILLS } from '../../scripts/seed/skills.data.js';
import { seedSkills, validateTaxonomy } from './seedSkills.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

describe('the R1 taxonomy file', () => {
  it('is valid and has the approved shape', () => {
    const skills = validateTaxonomy(SKILLS);
    const byKind = (k) => skills.filter((s) => s.kind === k).map((s) => s.slug);
    expect(byKind('LANGUAGE')).toEqual(['cpp']);
    expect(byKind('UMBRELLA')).toEqual(['dsa']);
    expect(byKind('TOPIC')).toEqual([
      'arrays-hashing',
      'strings',
      'sorting-binary-search',
      'two-pointers-sliding-window',
      'linear-data-structures',
      'trees-graphs',
      'dynamic-programming',
    ]);
    expect(byKind('CLAIM_ONLY')).toHaveLength(11);
    expect(skills.find((s) => s.slug === 'cpp').languageKey).toBe('cpp17');
  });
});

describe('validateTaxonomy', () => {
  const base = { slug: 'a', name: 'Alpha', kind: 'TOPIC', category: 'Tools' };
  it('rejects names that differ only by case/whitespace', () => {
    expect(() => validateTaxonomy([base, { ...base, slug: 'b', name: ' ALPHA ' }])).toThrow(
      /Duplicate name/,
    );
  });
  it('rejects an alias that is another skill’s name', () => {
    expect(() =>
      validateTaxonomy([base, { ...base, slug: 'b', name: 'Beta', aliases: ['alpha'] }]),
    ).toThrow(/Duplicate/);
  });
  it('rejects duplicate slugs and malformed entries', () => {
    expect(() => validateTaxonomy([base, { ...base, name: 'Beta' }])).toThrow(/Duplicate slug/);
    expect(() => validateTaxonomy([{ ...base, kind: 'NOPE' }])).toThrow();
    expect(() => validateTaxonomy([{ ...base, extra: 1 }])).toThrow();
  });
});

describe('seedSkills', () => {
  it('creates everything, then is a no-op on a second run', async () => {
    const first = await seedSkills(SKILLS);
    expect(first.created).toHaveLength(SKILLS.length);
    const second = await seedSkills(SKILLS);
    expect(second).toMatchObject({ created: [], updated: [], notInFile: [] });
    expect(second.unchanged).toHaveLength(SKILLS.length);
    expect(await Skill.countDocuments()).toBe(SKILLS.length);
  });

  it('updates changed fields but keeps the same document (id) and slug', async () => {
    await seedSkills(SKILLS);
    const before = await Skill.findOne({ slug: 'git' }).lean();
    const edited = SKILLS.map((s) =>
      s.slug === 'git' ? { ...s, description: 'Version control with Git and GitHub.' } : s,
    );
    const r = await seedSkills(edited);
    expect(r.updated).toEqual(['git']);
    const after = await Skill.findOne({ slug: 'git' }).lean();
    expect(after._id).toEqual(before._id);
    expect(after.description).toBe('Version control with Git and GitHub.');
  });

  it('retiring a skill (INACTIVE) leaves existing claims intact (P4-3)', async () => {
    await seedSkills(SKILLS);
    const java = await Skill.findOne({ slug: 'java' });
    await StudentSkill.create({ studentId: new mongoose.Types.ObjectId(), skillId: java._id });
    await seedSkills(SKILLS.map((s) => (s.slug === 'java' ? { ...s, status: 'INACTIVE' } : s)));
    expect((await Skill.findById(java._id).lean()).status).toBe('INACTIVE');
    expect(await StudentSkill.countDocuments({ skillId: java._id })).toBe(1);
  });

  it('never deletes: skills missing from the file are only reported', async () => {
    await seedSkills(SKILLS);
    const r = await seedSkills(SKILLS.filter((s) => s.slug !== 'git'));
    expect(r.notInFile).toEqual(['git']);
    expect(await Skill.exists({ slug: 'git' })).toBeTruthy();
  });

  it('validates the whole file before writing anything', async () => {
    await expect(
      seedSkills([...SKILLS, { slug: 'bad', name: 'C++', kind: 'TOPIC', category: 'Tools' }]),
    ).rejects.toThrow(/Duplicate/);
    expect(await Skill.countDocuments()).toBe(0);
  });
});

describe('retiring and bringing back a skill, for evidence', () => {
  const withStatus = (status) => SKILLS.map((s) => (s.slug === 'strings' ? { ...s, status } : s));
  const strings = () => Skill.findOne({ slug: 'strings' }).lean();

  it('records when, and how many challenges counted just before', async () => {
    await seedSkills(SKILLS);
    const topic = await strings();
    for (let i = 0; i < 3; i += 1) {
      const version = await storedVersion({ skillIds: [topic._id], validated: i < 2 });
      await Challenge.collection.insertOne({
        _id: version.challengeId,
        slug: `c-${i}`,
        status: 'PUBLISHED',
        currentVersionId: version._id,
      });
    }
    await EvidenceState.create({ studentId: newId(), rulesVersion: 'v1', revision: 1 });

    const now = new Date('2026-06-01T00:00:00Z');
    await seedSkills(withStatus('INACTIVE'), { now });
    expect(await strings()).toMatchObject({ retiredAt: now, availabilityAtRetirement: 2 });
    expect((await EvidenceState.findOne().lean()).dueAt).toEqual(now);

    // Running it again keeps the first retirement.
    await seedSkills(withStatus('INACTIVE'), { now: new Date('2027-01-01T00:00:00Z') });
    expect((await strings()).retiredAt).toEqual(now);

    await seedSkills(SKILLS);
    expect(await strings()).toMatchObject({ retiredAt: null, availabilityAtRetirement: null });
  });
});
