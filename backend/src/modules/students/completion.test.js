import { describe, expect, it } from 'vitest';
import { computeCompletion } from './completion.js';

const full = {
  headline: 'CS undergrad',
  education: { institution: 'Anna University', degree: 'B.E.', graduationYear: 2027 },
  bio: 'x'.repeat(50),
  links: { github: 'https://github.com/ada' },
};

describe('computeCompletion (P4-12)', () => {
  it('five equal items, 20% each', () => {
    expect(computeCompletion({ profile: null, claimsCount: 0 }).percent).toBe(0);
    expect(computeCompletion({ profile: full, claimsCount: 3 }).percent).toBe(100);
    expect(computeCompletion({ profile: { headline: 'x' }, claimsCount: 0 }).percent).toBe(20);
  });

  it('applies each rule precisely', () => {
    const done = (profile, claimsCount = 0) =>
      Object.fromEntries(
        computeCompletion({ profile, claimsCount }).items.map((i) => [i.key, i.done]),
      );
    expect(done({ ...full, bio: 'x'.repeat(49) }).bio).toBe(false);
    expect(done({ ...full, education: { institution: 'A', degree: 'B' } }).education).toBe(false); // no year
    expect(done({ ...full, links: { github: null, linkedin: null, portfolio: null } }).links).toBe(
      false,
    );
    expect(done(full, 2).skills).toBe(false);
    expect(done(full, 3).skills).toBe(true);
  });
});
