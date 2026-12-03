import { describe, expect, it } from 'vitest';
import { countAvailability, deriveStatus, isStale, requirementsFor } from './status.js';
import { ACTIVE_RULES_VERSION, rulesFor } from './rules/index.js';
import { SKILLS, at } from './fixtures.js';

const rules = rulesFor(ACTIVE_RULES_VERSION);
const facts = (uniqueAssessed, uniquePassed, passedMediumOrHard) => ({
  uniqueAssessed,
  uniquePassed,
  passedMediumOrHard,
});

describe('the decision table', () => {
  it.each([
    // claimed, facts, available, status
    [false, null, 9, null],
    [true, null, 9, 'CLAIMED'],
    [false, facts(0, 0, 0), 9, null],
    [true, facts(0, 0, 0), 9, 'CLAIMED'],
    [true, facts(1, 0, 0), 9, 'ASSESSED'],
    [false, facts(7, 0, 0), 9, 'ASSESSED'],
    [true, facts(1, 1, 0), 9, 'PARTIALLY_DEMONSTRATED'],
    [true, facts(2, 2, 2), 9, 'PARTIALLY_DEMONSTRATED'],
    [true, facts(3, 3, 0), 9, 'PARTIALLY_DEMONSTRATED'],
    [true, facts(9, 9, 0), 9, 'PARTIALLY_DEMONSTRATED'],
    [true, facts(3, 3, 1), 0, 'PARTIALLY_DEMONSTRATED'],
    [true, facts(3, 3, 1), 3, 'PARTIALLY_DEMONSTRATED'],
    [true, facts(3, 3, 1), 4, 'DEMONSTRATED'],
    [false, facts(3, 3, 1), 4, 'DEMONSTRATED'],
    [true, facts(8, 5, 4), 12, 'DEMONSTRATED'],
  ])('claimed %s, %o, %i available → %s', (claimed, row, available, status) => {
    expect(deriveStatus({ claimed, facts: row, available, rules })).toBe(status);
  });

  it('lists the three requirements with where the student stands', () => {
    expect(requirementsFor({ facts: facts(2, 2, 0), available: 4, rules })).toEqual([
      { key: 'UNIQUE_PASSED', required: 3, actual: 2, met: false },
      { key: 'PASSED_MEDIUM_OR_HARD', required: 1, actual: 0, met: false },
      { key: 'AVAILABLE_CHALLENGES', required: 4, actual: 4, met: true },
    ]);
    expect(requirementsFor({ facts: null, available: 1, rules }).map((r) => r.actual)).toEqual([
      0, 0, 1,
    ]);
  });

  it('labels evidence older than a year, without changing a status', () => {
    expect(isStale(at(0), at(365), rules)).toBe(false);
    expect(isStale(at(0), at(366), rules)).toBe(true);
    expect(isStale(null, at(366), rules)).toBe(false);
  });

  it('knows only released rule versions', () => {
    expect(rules.version).toBe('v1');
    expect(() => rulesFor('v9')).toThrow('Unknown evidence rules version');
    expect(() => rulesFor('toString')).toThrow('Unknown evidence rules version');
  });
});

describe('availability', () => {
  const version = (skillIds, languages = ['cpp17']) => ({ skillIds, languages });
  const versions = [
    version(['sorting', 'dsa']),
    version(['sorting', 'dsa']),
    version(['strings', 'dsa']),
    version(['dsa'], []),
  ];

  it('counts tagged versions, and by language for a language skill', () => {
    const counts = countAvailability({ versions, skills: SKILLS });
    expect(Object.fromEntries(counts)).toEqual({
      cpp: 3,
      dsa: 4,
      sorting: 2,
      strings: 1,
      react: 0,
    });
  });

  it('keeps what a retired skill had when it was retired', () => {
    const retired = [
      { _id: 'sorting', kind: 'TOPIC', status: 'INACTIVE', availabilityAtRetirement: 5 },
      { _id: 'strings', kind: 'TOPIC', status: 'INACTIVE', availabilityAtRetirement: null },
      { _id: 'dsa', kind: 'UMBRELLA', status: 'ACTIVE', availabilityAtRetirement: 99 },
    ];
    expect(Object.fromEntries(countAvailability({ versions, skills: retired }))).toEqual({
      sorting: 5,
      strings: 1,
      dsa: 4,
    });
  });
});
