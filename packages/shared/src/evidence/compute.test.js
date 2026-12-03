import { describe, expect, it } from 'vitest';
import { computeSkillEvidence, eligibleAssessments } from './compute.js';
import { RULES_V1 } from './rules/v1.js';
import { SKILLS, at, inputOf, work } from './fixtures.js';

const compute = (items, { skills = SKILLS, input = inputOf(items) } = {}) =>
  computeSkillEvidence({ assessments: eligibleAssessments(input), skills, rules: RULES_V1 });

const skill = (rows, id) => rows.find((r) => r.skillId === id);
const pass = (challenge, over) => work({ challenge, ...over });
const fail = (challenge, over) => work({ challenge, verdict: 'WRONG_ANSWER', ...over });

describe('which results count', () => {
  const usable = (change, validated = true) => {
    const item = work();
    const input = inputOf([item]);
    change?.(input.submissions[0], input.evaluations[0]);
    if (!validated) input.validatedVersionIds = [];
    return eligibleAssessments(input).length;
  };

  it('counts a completed submission through its own evaluation', () => {
    expect(usable()).toBe(1);
  });

  it.each(['QUEUED', 'PROCESSING', 'INTERNAL_ERROR'])('ignores a %s submission', (state) => {
    expect(usable((s) => (s.state = state))).toBe(0);
  });

  it.each([
    ['no evaluation', (s) => (s.evaluationId = 'missing')],
    ['another submission’s evaluation', (_, e) => (e.submissionId = 'other')],
    ['another student’s', (_, e) => (e.studentId = 'other')],
    ['another challenge’s', (_, e) => (e.challengeId = 'other')],
    ['another version’s', (_, e) => (e.challengeVersionId = 'other')],
    ['an unknown verdict', (_, e) => (e.verdict = 'INTERNAL_ERROR')],
  ])('ignores %s', (_name, change) => {
    expect(usable(change)).toBe(0);
  });

  it('ignores a version that was never validated', () => {
    expect(usable(null, false)).toBe(0);
  });

  it('ignores an evaluation no submission points at', () => {
    const stray = work();
    stray.submission.state = 'QUEUED';
    stray.submission.evaluationId = null;
    expect(compute([stray])).toEqual([]);
  });
});

describe('which skills it is evidence for', () => {
  it('is the pinned version’s tags and the language', () => {
    const rows = compute([work()]);
    expect(rows.map((r) => r.skillId)).toEqual(['cpp', 'dsa', 'sorting']);
  });

  it('never a claim-only or unknown skill', () => {
    const rows = compute([work({ skillIds: ['react', 'nothing', 'dsa'] })]);
    expect(rows.map((r) => r.skillId)).toEqual(['cpp', 'dsa']);
  });

  it('keeps old tags on old work and new tags on new work', () => {
    const rows = compute([
      pass('c1', { version: 1, skillIds: ['sorting'] }),
      pass('c1', { version: 2, skillIds: ['strings'], day: 1 }),
    ]);
    expect(skill(rows, 'sorting').contributions[0]).toMatchObject({ versionNumber: 1 });
    expect(skill(rows, 'strings').contributions[0]).toMatchObject({ versionNumber: 2 });
    expect(skill(rows, 'cpp').uniquePassed).toBe(1); // one challenge, two versions
  });

  it('takes nothing submitted at or after a skill’s retirement', () => {
    const skills = SKILLS.map((s) => (s._id === 'sorting' ? { ...s, retiredAt: at(5) } : s));
    const rows = compute([pass('c1', { day: 4 }), pass('c2', { day: 5 }), pass('c3', { day: 6 })], {
      skills,
    });
    expect(skill(rows, 'sorting').uniquePassed).toBe(1);
    expect(skill(rows, 'dsa').uniquePassed).toBe(3);
  });

  it('has nothing for no work', () => {
    expect(compute([])).toEqual([]);
  });
});

describe('counting', () => {
  it('counts a challenge once, however often it was passed', () => {
    const row = skill(
      compute([pass('c1'), pass('c1', { day: 1 }), pass('c1', { day: 2, version: 2 })]),
      'sorting',
    );
    expect(row).toMatchObject({ uniqueAssessed: 1, uniquePassed: 1, level: 2 });
    expect(row.contributions[0].attempts).toBe(3);
    expect(row.lastAssessedAt).toEqual(at(2));
  });

  it.each([
    'WRONG_ANSWER',
    'COMPILATION_ERROR',
    'TIME_LIMIT_EXCEEDED',
    'RUNTIME_ERROR',
    'MEMORY_LIMIT_EXCEEDED',
  ])('%s is an assessment, never a pass', (verdict) => {
    const row = skill(compute([work({ verdict })]), 'sorting');
    expect(row).toMatchObject({ uniqueAssessed: 1, uniquePassed: 0, level: 1 });
    expect(row.contributions[0]).toMatchObject({ passed: false, firstPassedAt: null });
  });

  it('counts challenges and passes by difficulty', () => {
    const row = skill(
      compute([
        pass('c1', { difficulty: 'EASY' }),
        fail('c2', { difficulty: 'MEDIUM' }),
        pass('c3', { difficulty: 'HARD' }),
      ]),
      'sorting',
    );
    expect(row).toMatchObject({ uniqueAssessed: 3, uniquePassed: 2, passedMediumOrHard: 1 });
    expect(row.byDifficulty).toEqual({
      EASY: { assessed: 1, passed: 1 },
      MEDIUM: { assessed: 1, passed: 0 },
      HARD: { assessed: 1, passed: 1 },
    });
  });

  it.each([
    ['two passes', ['MEDIUM', 'HARD'], 2],
    ['three Easy', ['EASY', 'EASY', 'EASY'], 2],
    ['three with a Medium', ['EASY', 'EASY', 'MEDIUM'], 3],
    ['three with a Hard', ['HARD', 'EASY', 'EASY'], 3],
  ])('%s is level %i', (_name, difficulties, level) => {
    const items = difficulties.map((difficulty, i) => pass(`c${i}`, { difficulty, day: i }));
    expect(skill(compute(items), 'sorting').level).toBe(level);
  });

  it('dates the count thresholds from the pass that completed them', () => {
    const row = skill(
      compute([
        pass('c4', { difficulty: 'MEDIUM', day: 9 }),
        pass('c1', { day: 1 }),
        pass('c2', { day: 2 }),
        pass('c3', { day: 3 }),
      ]),
      'sorting',
    );
    expect(row.countsMetAt).toEqual(at(9));
  });
});

describe('the submission that stands for a challenge', () => {
  const representative = (items) => skill(compute(items), 'sorting').contributions[0];

  it('is the earliest pass', () => {
    const chosen = representative([
      fail('c1', { id: 'a', day: 0 }),
      pass('c1', { id: 'c', day: 2 }),
      pass('c1', { id: 'b', day: 1 }),
    ]);
    expect(chosen).toMatchObject({ submissionId: 'sb', passed: true, attempts: 3 });
    expect(chosen.firstPassedAt).toEqual(at(1));
  });

  it('settles equal times by submission id', () => {
    expect(representative([pass('c1', { id: 'b' }), pass('c1', { id: 'a' })]).submissionId).toBe(
      'sa',
    );
  });

  it('without a pass is the best score, then the latest', () => {
    const chosen = representative([
      fail('c1', { id: 'a', score: 80, day: 0 }),
      fail('c1', { id: 'b', score: 80, day: 1 }),
      fail('c1', { id: 'c', score: 20, day: 2 }),
    ]);
    expect(chosen).toMatchObject({ submissionId: 'sb', passed: false });
  });
});

describe('determinism', () => {
  it('gives the same result whatever order the records arrive in', () => {
    const items = [
      pass('c3', { day: 3, difficulty: 'MEDIUM' }),
      fail('c1', { day: 1 }),
      pass('c2', { day: 2, skillIds: ['strings', 'dsa'] }),
      pass('c1', { day: 4 }),
    ];
    const first = compute(items);
    expect(compute([...items].reverse())).toEqual(first);
    expect(compute([items[2], items[0], items[3], items[1]])).toEqual(first);
  });

  it('stamps the rules it used', () => {
    expect(compute([work()]).every((r) => r.rulesVersion === 'v1')).toBe(true);
  });
});
