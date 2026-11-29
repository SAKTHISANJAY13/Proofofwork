/**
 * What anyone but an admin receives. Allow-lists, kept apart from the admin shapes:
 * nothing here can carry a hidden test, a reference solution, a draft, an internal id
 * or a count of hidden tests.
 */

const skillViews = (skillIds, skillsById) =>
  skillIds
    .map((id) => skillsById.get(String(id)))
    .filter(Boolean)
    .map((skill) => ({ slug: skill.slug, name: skill.name }));

/** One row of the explorer. */
export function toChallengeListItem(challenge, skillsById) {
  return {
    slug: challenge.slug,
    title: challenge.listing.title,
    difficulty: challenge.listing.difficulty,
    skills: skillViews(challenge.listing.skillIds, skillsById),
    publishedAt: challenge.publishedAt,
  };
}

/** The challenge page. `examples` are the public test cases (P6-6). */
export function toChallengePage({ challenge, version, examples, skillsById }) {
  return {
    slug: challenge.slug,
    title: version.title,
    version: version.number,
    statement: version.statement,
    inputFormat: version.inputFormat,
    outputFormat: version.outputFormat,
    constraints: version.constraints,
    examples: examples.map((test) => ({
      input: test.input,
      output: test.expectedOutput,
      explanation: test.explanation ?? null,
    })),
    difficulty: version.difficulty,
    skills: skillViews(version.skillIds, skillsById),
    limits: {
      timeLimitMs: version.limits.timeLimitMs,
      memoryLimitMb: version.limits.memoryLimitMb,
    },
    languages: [...version.languages],
    publishedAt: challenge.publishedAt,
  };
}
