import { baseRoutes, fail, installFakeBackend, noContent, ok, student } from './fakeBackend.js';
import { admin, signedIn } from './organizationBackend.js';

export const TOPICS = [
  { id: 's1', slug: 'arrays-hashing', name: 'Arrays & Hashing', kind: 'TOPIC', active: true },
  { id: 's2', slug: 'strings', name: 'Strings', kind: 'TOPIC', active: true },
  { id: 's3', slug: 'dynamic-programming', name: 'Dynamic Programming', kind: 'TOPIC' },
];
export const DSA = {
  id: 's0',
  slug: 'dsa',
  name: 'Data Structures & Algorithms',
  kind: 'UMBRELLA',
};

const topicRoute = { 'GET /skills': () => ok(TOPICS) };

// ---- What students read ----

export const listItem = (over = {}) => ({
  slug: 'sum-two',
  title: 'Sum Two Numbers',
  difficulty: 'EASY',
  skills: [{ slug: 'strings', name: 'Strings' }],
  publishedAt: '2026-11-20T10:00:00Z',
  ...over,
});

export const challengePage = (over = {}) => ({
  ...listItem(),
  version: 1,
  statement: 'Print the **sum** of two integers.',
  inputFormat: 'Two integers.',
  outputFormat: 'One integer.',
  constraints: '- Small numbers only.',
  examples: [{ input: '1 2\n', output: '3\n', explanation: 'One plus two.' }],
  limits: { timeLimitMs: 1500, memoryLimitMb: 128 },
  languages: ['cpp17'],
  ...over,
});

/**
 * The student API. `items` are filtered like the server does; `pageSize` pages them.
 * `pages` maps an address to what GET /challenges/:slug returns.
 */
export function installStudentChallenges({
  user = student,
  items = [listItem()],
  pages = { 'sum-two': challengePage() },
  pageSize = 20,
  routes = {},
} = {}) {
  const list = ({ params = {} }) => {
    const wanted = [params.skill ?? []].flat();
    const matching = items.filter(
      (c) =>
        (!params.q || c.title.toLowerCase().includes(params.q.toLowerCase())) &&
        (!params.difficulty || c.difficulty === params.difficulty) &&
        wanted.every((slug) => c.skills.some((s) => s.slug === slug)),
    );
    const from = Number(params.cursor ?? 0);
    const next = from + pageSize < matching.length ? String(from + pageSize) : null;
    return {
      status: 200,
      data: { data: matching.slice(from, from + pageSize), meta: { nextCursor: next } },
    };
  };
  const pageRoutes = Object.fromEntries(
    Object.entries(pages).map(([slug, page]) => [`GET /challenges/${slug}`, () => ok(page)]),
  );
  return installFakeBackend(
    baseRoutes({
      ...signedIn(user),
      ...topicRoute,
      'GET /challenges': list,
      ...pageRoutes,
      ...routes,
    }),
  );
}

// ---- What administrators manage ----

export const testRow = (id, order, visibility = 'HIDDEN', over = {}) => ({
  id,
  order,
  visibility,
  inputBytes: 4,
  outputBytes: 2,
  inputPreview: `in ${id}\n`,
  outputPreview: `out ${id}\n`,
  explanation: null,
  ...over,
});

export const version = (over = {}) => ({
  number: 1,
  state: 'DRAFT',
  title: 'Sum Two Numbers',
  statement: 'Print the **sum**.',
  inputFormat: 'Two integers.',
  outputFormat: 'One integer.',
  constraints: 'Small.',
  difficulty: 'EASY',
  skills: [TOPICS[1], DSA],
  limits: { timeLimitMs: 1000, memoryLimitMb: 256 },
  languages: ['cpp17'],
  referenceSolution: null,
  tests: [testRow('t1', 1, 'PUBLIC'), testRow('t2', 2)],
  changeNote: null,
  publishedAt: null,
  validatedAt: null,
  validation: null,
  ...over,
});

const publishedVersion = (over = {}) =>
  version({ state: 'PUBLISHED', publishedAt: '2026-11-20T10:00:00Z', ...over });

/** A challenge as the admin API returns it. `kind`: 'draft' | 'published' | 'archived'. */
export function adminChallenge(kind = 'draft', over = {}) {
  const draft = kind === 'draft';
  const current = draft ? null : publishedVersion();
  return {
    id: 'c1',
    slug: 'sum-two',
    status: draft ? 'DRAFT' : kind === 'archived' ? 'ARCHIVED' : 'PUBLISHED',
    title: 'Sum Two Numbers',
    difficulty: 'EASY',
    skills: [TOPICS[1], DSA],
    currentVersion: draft ? null : 1,
    draftVersion: draft ? 1 : null,
    revision: 3,
    publishedAt: draft ? null : '2026-11-20T10:00:00Z',
    archivedAt: kind === 'archived' ? '2026-11-25T10:00:00Z' : null,
    createdAt: '2026-11-18T10:00:00Z',
    updatedAt: '2026-11-21T10:00:00Z',
    draft: draft ? version() : null,
    current,
    versions: [
      draft
        ? { number: 1, state: 'DRAFT', publishedAt: null, validatedAt: null, changeNote: null }
        : {
            number: 1,
            state: 'PUBLISHED',
            publishedAt: '2026-11-20T10:00:00Z',
            validatedAt: null,
            changeNote: null,
          },
    ],
    publishIssues: draft ? [] : null,
    history: [
      { action: 'CHALLENGE_CREATED', at: '2026-11-18T10:00:00Z', version: 1, change: null },
    ],
    ...over,
  };
}

/**
 * The admin API for one challenge ('c1'). `state.challenge` is what GET returns; every
 * successful change bumps its revision. Tests script outcomes with `routes` or by
 * replacing `fake.routes[...]`.
 */
export function installAdminChallenges({
  user = admin,
  challenge = adminChallenge(),
  testData = {},
  routes = {},
} = {}) {
  const state = { challenge };
  const base = '/admin/challenges';
  const one = `${base}/c1`;
  /** Apply a change, bump the revision, answer with the challenge. */
  const change = (update, status) => (call) => {
    state.challenge = {
      ...state.challenge,
      ...(typeof update === 'function' ? update(call, state.challenge) : update),
      revision: state.challenge.revision + 1,
    };
    return ok(state.challenge, status);
  };
  const full = (id) => ({
    id,
    visibility: id === 't1' ? 'PUBLIC' : 'HIDDEN',
    input: `in ${id}\n`,
    expectedOutput: `out ${id}\n`,
    explanation: id === 't1' ? 'Because.' : null,
    ...testData[id],
  });
  const testRoutes = Object.fromEntries(
    ['t1', 't2'].flatMap((id) => [
      [`GET ${one}/versions/1/tests/${id}`, () => ok(full(id))],
      [`PUT ${one}/draft/tests/${id}`, change({})],
      [`DELETE ${one}/draft/tests/${id}`, change({})],
    ]),
  );

  const fake = installFakeBackend(
    baseRoutes({
      ...signedIn(user),
      ...topicRoute,
      [`GET ${base}`]: () => ({
        status: 200,
        data: { data: [state.challenge], meta: { nextCursor: null } },
      }),
      [`POST ${base}`]: () => ok(state.challenge, 201),
      [`GET ${one}`]: () =>
        state.challenge ? ok(state.challenge) : fail(404, 'NOT_FOUND', 'Challenge not found.'),
      [`DELETE ${one}`]: () => noContent(),
      [`GET ${one}/versions/1`]: () => ok(state.challenge.draft ?? state.challenge.current),
      [`PATCH ${one}/draft`]: change((call, now) => {
        const { revision: _revision, limits, topicIds: _topics, ...fields } = call.body;
        return {
          draft: { ...now.draft, ...fields, limits: { ...now.draft.limits, ...limits } },
        };
      }),
      [`POST ${one}/draft/tests`]: change({}, 201),
      [`PUT ${one}/draft/test-order`]: change((call, now) => ({
        draft: {
          ...now.draft,
          tests: call.body.testIds.map((id, i) => ({
            ...now.draft.tests.find((t) => t.id === id),
            order: i + 1,
          })),
        },
      })),
      [`POST ${one}/publish`]: change(() => adminChallenge('published')),
      [`POST ${one}/draft`]: change(() => ({
        ...adminChallenge('published'),
        draft: version({ number: 2 }),
        draftVersion: 2,
        publishIssues: [],
      })),
      [`DELETE ${one}/draft`]: change(() => adminChallenge('published')),
      [`POST ${one}/archive`]: change(() => adminChallenge('archived')),
      ...testRoutes,
      ...routes,
    }),
  );
  return Object.assign(fake, { state });
}
