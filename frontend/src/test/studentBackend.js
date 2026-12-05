import { baseRoutes, fail, installFakeBackend, noContent, ok, student } from './fakeBackend.js';

export const skill = (id, name, over = {}) => ({
  id,
  name,
  slug: id,
  description: '',
  category: 'Tools',
  kind: 'CLAIM_ONLY',
  assessable: false,
  active: true,
  ...over,
});

export const CPP = skill('s-cpp', 'C++', {
  category: 'Languages',
  kind: 'LANGUAGE',
  assessable: true,
});
export const DP = skill('s-dp', 'Dynamic Programming', {
  category: 'Algorithms & Data Structures',
  kind: 'TOPIC',
  assessable: true,
});
export const GIT = skill('s-git', 'Git');

export const claimOf = (s) => ({
  skill: s,
  evidenceStatus: 'CLAIMED',
  claimedAt: '2026-11-27T10:00:00Z',
});

/** The server's evidence entry for one skill; by default a claim with nothing assessed. */
export const evidenceEntry = (s, over = {}) => ({
  skill: s,
  claimed: true,
  status: 'CLAIMED',
  evidence: null,
  available: 0,
  requirements: s.assessable
    ? [
        { key: 'UNIQUE_PASSED', required: 3, actual: 0, met: false },
        { key: 'PASSED_MEDIUM_OR_HARD', required: 1, actual: 0, met: false },
        { key: 'AVAILABLE_CHALLENGES', required: 4, actual: 0, met: false },
      ]
    : [],
  rulesVersion: 'v1',
  ...over,
});

export const NOT_PENDING = { pending: false, delayed: false, calculatedAt: null };

export function makeProfile(over = {}) {
  return {
    fullName: 'Ada Lovelace',
    email: 'ada@example.com',
    emailVerified: true,
    headline: 'CS undergrad',
    bio: 'I like graph problems.',
    location: 'Chennai, India',
    education: {
      institution: 'Anna University',
      degree: 'B.E.',
      fieldOfStudy: 'CSE',
      graduationYear: 2027,
    },
    links: { github: 'https://github.com/ada', linkedin: null, portfolio: null },
    visibility: { discoverable: false, publicLink: { active: false, createdAt: null } },
    completion: {
      percent: 60,
      items: [
        { key: 'headline', label: 'Add a headline', done: true },
        { key: 'education', label: 'Add your education', done: true },
        { key: 'bio', label: 'Write a short bio (at least 50 characters)', done: false },
        { key: 'links', label: 'Add a GitHub, LinkedIn or portfolio link', done: true },
        { key: 'skills', label: 'Claim at least 3 skills', done: false },
      ],
    },
    updatedAt: null,
    ...over,
  };
}

/**
 * A small stateful fake of the student API: writes change the state that later reads
 * return, like the real server. Pass `routes` to override any endpoint.
 */
export function installStudentBackend({
  profile = makeProfile(),
  claims = [],
  skills = [CPP, DP, GIT],
  user = student,
  routes = {},
} = {}) {
  const state = { profile, claims: [...claims], skills, linkCount: 0 };
  const apply = (changes) => {
    state.profile = { ...state.profile, ...changes };
    return ok(state.profile);
  };

  const fake = installFakeBackend(
    baseRoutes({
      'GET /auth/me': () =>
        ok({ user: { ...user, fullName: state.profile.fullName }, profile: null, org: null }),
      'GET /students/me/profile': () => ok(state.profile),
      'PATCH /students/me/profile': (call) => apply(call.body),
      'PATCH /students/me/visibility': (call) =>
        apply({
          visibility: { ...state.profile.visibility, discoverable: call.body.discoverable },
        }),
      'POST /students/me/public-link': () => {
        state.linkCount += 1;
        const token = String(state.linkCount).repeat(43).slice(0, 43);
        const createdAt = `2026-11-27T10:00:0${state.linkCount}Z`;
        apply({
          visibility: { ...state.profile.visibility, publicLink: { active: true, createdAt } },
        });
        return ok({ urlPath: `/p#${token}`, createdAt }, 201);
      },
      'DELETE /students/me/public-link': () => {
        apply({
          visibility: {
            ...state.profile.visibility,
            publicLink: { active: false, createdAt: null },
          },
        });
        return noContent();
      },
      'GET /students/me/skills': () => ok(state.claims),
      'GET /insights/me': () =>
        ok({
          calculation: NOT_PENDING,
          skills: [],
          recommendations: [],
          ai: { state: 'UNAVAILABLE', consented: false },
        }),
      'GET /evidence/me': () =>
        ok({
          rulesVersion: 'v1',
          calculation: NOT_PENDING,
          disclaimer: 'Not proctored.',
          totals: {
            claimed: state.claims.length,
            assessed: 0,
            demonstrated: 0,
            passedChallenges: 0,
          },
          skills: state.claims.map((c) => evidenceEntry(c.skill)),
        }),
      'GET /submissions': () => ({
        status: 200,
        data: { data: [], meta: { limit: 5, nextCursor: null } },
      }),
      'POST /students/me/skills': (call) => {
        const found = state.skills.find((s) => s.id === call.body.skillId);
        if (!found) return fail(404, 'NOT_FOUND', 'Skill not found.');
        const claim = claimOf(found);
        state.claims.push(claim);
        return ok(claim, 201);
      },
      'GET /skills': (call) => {
        const { q = '', category, kind } = call.params ?? {};
        return ok(
          state.skills.filter(
            (s) =>
              s.active &&
              s.name.toLowerCase().includes(q.toLowerCase()) &&
              (!category || s.category === category) &&
              (!kind || s.kind === kind),
          ),
        );
      },
      'GET /skills/categories': () =>
        ok(
          [...new Set(state.skills.map((s) => s.category))].map((category) => ({
            category,
            count: 1,
          })),
        ),
      ...routes,
    }),
  );
  // DELETE /students/me/skills/:id has the id in its path.
  for (const s of skills.concat(claims.map((c) => c.skill))) {
    fake.routes[`DELETE /students/me/skills/${s.id}`] ??= () => {
      state.claims = state.claims.filter((c) => c.skill.id !== s.id);
      return noContent();
    };
  }
  return { ...fake, state };
}
