import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { NETWORK_ERROR, fail, ok, student } from '../../test/fakeBackend.js';
import { installOrganizationBackend, makeOrg } from '../../test/organizationBackend.js';
import { CPP, DP, GIT } from '../../test/studentBackend.js';

afterEach(() => vi.restoreAllMocks());

const ID = 'a'.repeat(24);
const result = (name, id = ID) => ({
  studentId: id,
  fullName: name,
  headline: 'Graphs',
  institution: 'Anna University',
  graduationYear: 2027,
  matchedSkills: [{ name: DP.name, slug: DP.slug, status: 'DEMONSTRATED', uniquePassed: 4 }],
});
const page = (items, nextCursor = null) => ({
  status: 200,
  data: { data: items, meta: { limit: 20, nextCursor } },
});
const profile = {
  studentId: ID,
  fullName: 'Ada Lovelace',
  headline: null,
  bio: null,
  location: null,
  education: null,
  links: { github: null, linkedin: null, portfolio: null },
  disclaimer: 'Not proctored.',
  skills: [
    {
      name: DP.name,
      slug: DP.slug,
      category: DP.category,
      claimed: false,
      status: 'PARTIALLY_DEMONSTRATED',
      available: 3,
      requirements: [{ key: 'UNIQUE_PASSED', required: 3, actual: 2, met: false }],
      evidence: {
        assessed: 3,
        passed: 2,
        passedByDifficulty: { EASY: 1, MEDIUM: 1, HARD: 0 },
        lastAssessedAt: '2026-11-01T10:00:00Z',
        stale: false,
      },
    },
    {
      name: CPP.name,
      slug: CPP.slug,
      category: CPP.category,
      claimed: true,
      status: 'CLAIMED',
      available: 0,
      requirements: [],
      evidence: null,
    },
  ],
};
const filter = (name) => screen.findByRole('checkbox', { name });
const statusSelect = () => screen.getByLabelText('Minimum status, for every chosen skill');
/** A response the test releases when it chooses to. */
const held = () => {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

const open = (path, routes, options = {}) => {
  const fake = installOrganizationBackend({
    ...options,
    routes: { 'GET /skills': () => ok([CPP, DP, GIT]), ...routes },
  });
  const utils = renderApp(path);
  return { fake, ...utils };
};
const searches = (fake) => fake.calls.filter((c) => c.path === '/candidates');

describe('/employer/candidates', () => {
  it('asks for nothing until a skill is chosen, then keeps the search in the address', async () => {
    const { fake, router } = open('/employer/candidates', {
      'GET /candidates': (call) =>
        call.params.cursor ? page([result('Bob', 'b'.repeat(24))]) : page([result('Ada')], 'n'),
    });
    const box = await screen.findByRole('checkbox', { name: DP.name });
    expect(screen.getByText('Choose a skill to see candidates.')).toBeInTheDocument();
    // A skill that can't be assessed is not offered.
    expect(screen.queryByRole('checkbox', { name: GIT.name })).not.toBeInTheDocument();
    expect(searches(fake)).toHaveLength(0);

    fireEvent.click(box);
    expect(await screen.findByRole('link', { name: 'Ada' })).toHaveAttribute(
      'href',
      `/employer/candidates/${ID}`,
    );
    expect(searches(fake).at(-1).uri).toContain(`skill=${DP.slug}&status=DEMONSTRATED`);
    expect(router.state.location.search).toBe(`?skill=${DP.slug}`);

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('link', { name: 'Bob' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ada' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Minimum status, for every chosen skill'), {
      target: { value: 'ASSESSED' },
    });
    await screen.findByRole('link', { name: 'Ada' });
    expect(router.state.location.search).toBe(`?skill=${DP.slug}&status=ASSESSED`);
  });

  it('shows on each card only what the search returned', async () => {
    open(`/employer/candidates?skill=${DP.slug}`, {
      'GET /candidates': () => page([result('Ada')]),
    });
    const list = await screen.findByRole('list', { name: 'Candidates' });
    expect(list).toHaveTextContent('Anna University · 2027');
    expect(list).toHaveTextContent('Demonstrated');
    expect(list).toHaveTextContent('4 challenges passed');
    expect(list).not.toHaveTextContent(ID);
    // Skills are grouped as the taxonomy groups them.
    expect(await screen.findByRole('group', { name: DP.category })).toBeInTheDocument();
  });

  it('combines filters, removes one, and resets', async () => {
    const { fake, router } = open('/employer/candidates', {
      'GET /candidates': () => page([result('Ada')]),
    });
    fireEvent.click(await filter(DP.name));
    fireEvent.click(await filter(CPP.name));
    fireEvent.change(statusSelect(), { target: { value: 'PARTIALLY_DEMONSTRATED' } });
    await screen.findByRole('link', { name: 'Ada' });
    expect(searches(fake).at(-1).uri).toContain(
      `skill=${DP.slug}&skill=${CPP.slug}&status=PARTIALLY_DEMONSTRATED`,
    );

    fireEvent.click(screen.getByRole('button', { name: `Remove ${DP.name}` }));
    expect(router.state.location.search).toBe(`?skill=${CPP.slug}&status=PARTIALLY_DEMONSTRATED`);

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(router.state.location.search).toBe('');
    expect(screen.getByText('Choose a skill to see candidates.')).toBeInTheDocument();
    expect(statusSelect()).toHaveValue('DEMONSTRATED');
  });

  it('never repeats a person across pages, and starts again when a filter changes', async () => {
    const { fake } = open(`/employer/candidates?skill=${DP.slug}`, {
      'GET /candidates': (call) =>
        call.params.cursor
          ? page([result('Ada'), result('Bob', 'b'.repeat(24))])
          : page([result('Ada')], 'n'),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await screen.findByRole('link', { name: 'Bob' });
    expect(screen.getAllByRole('link', { name: 'Ada' })).toHaveLength(1);

    fireEvent.change(statusSelect(), { target: { value: 'ASSESSED' } });
    await screen.findByRole('button', { name: 'Load more' });
    expect(searches(fake).at(-1).uri).not.toContain('cursor');
    expect(screen.queryByRole('link', { name: 'Bob' })).not.toBeInTheDocument();
  });

  it('ignores an older search that answers late', async () => {
    const first = held();
    open(`/employer/candidates?skill=${DP.slug}`, {
      'GET /candidates': (call) =>
        call.uri.includes('ASSESSED') ? page([result('Bob')]) : first.promise,
    });
    expect(await screen.findByText('Searching…')).toBeInTheDocument();
    await filter(DP.name);
    fireEvent.change(statusSelect(), { target: { value: 'ASSESSED' } });
    await screen.findByRole('link', { name: 'Bob' });
    await act(async () => first.release(page([result('Ada')])));
    expect(screen.queryByRole('link', { name: 'Ada' })).not.toBeInTheDocument();
  });

  it('offers a reset, not a retry, for a search the server rejects', async () => {
    const { router } = open('/employer/candidates?skill=retired-skill', {
      'GET /candidates': () => fail(400, 'VALIDATION_ERROR'),
    });
    expect(await screen.findByText("This search can't be run")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    const results = screen.getByRole('region', { name: 'Results' });
    fireEvent.click(within(results).getByRole('button', { name: 'Reset filters' }));
    expect(router.state.location.search).toBe('');
  });

  it('keeps the search when coming back from a candidate', async () => {
    const { router } = open(`/employer/candidates?skill=${DP.slug}&status=ASSESSED`, {
      'GET /candidates': () => page([result('Ada')]),
      [`GET /candidates/${ID}`]: () => ok(profile),
    });
    fireEvent.click(await screen.findByRole('link', { name: 'Ada' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Back to search' }));
    await screen.findByRole('link', { name: 'Ada' });
    expect(router.state.location.search).toBe(`?skill=${DP.slug}&status=ASSESSED`);
  });

  it.each([
    ['a student', { user: student }, {}],
    [
      'an anonymous visitor',
      {},
      { 'GET /auth/me': () => fail(401, 'UNAUTHENTICATED'), 'POST /auth/refresh': () => fail(401) },
    ],
  ])('is not open to %s', async (_, options, routes) => {
    const { fake, router } = open(`/employer/candidates?skill=${DP.slug}`, routes, options);
    await waitFor(() => expect(router.state.location.pathname).not.toContain('/employer'));
    expect(searches(fake)).toHaveLength(0);
  });

  it('has empty and failure states', async () => {
    let down = true;
    open(`/employer/candidates?skill=${DP.slug}`, {
      'GET /candidates': () => (down ? NETWORK_ERROR : page([])),
    });
    expect(await screen.findByText("Couldn't search candidates")).toBeInTheDocument();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/No discoverable students match/)).toBeInTheDocument();
  });

  it.each(['PENDING', 'REJECTED', 'SUSPENDED'])(
    'offers no search to a %s organization',
    async (status) => {
      open(
        `/employer/candidates?skill=${DP.slug}`,
        { 'GET /candidates': () => fail(403, 'ORG_NOT_ACTIVE') },
        { organization: makeOrg({ status }) },
      );
      expect(await screen.findByText(/approved organizations only/)).toBeInTheDocument();
      const tabs = screen.getByRole('navigation', { name: 'Organization' });
      expect(within(tabs).queryByRole('link', { name: 'Candidates' })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Find candidates' })).toBeNull();
      expect(screen.queryByRole('checkbox')).toBeNull();
    },
  );
});

describe('/employer/candidates/:studentId', () => {
  it('shows evidence, and the passed challenges on request', async () => {
    open(`/employer/candidates/${ID}`, {
      [`GET /candidates/${ID}`]: () => ok(profile),
      [`GET /candidates/${ID}/skills/${DP.slug}`]: () => ({
        status: 200,
        data: {
          data: {
            studentId: ID,
            fullName: 'Ada Lovelace',
            skill: profile.skills[0],
            challenges: [
              {
                title: 'Coins',
                difficulty: 'MEDIUM',
                versionNumber: 1,
                passedAt: '2026-11-01T10:00:00Z',
              },
            ],
          },
          meta: { limit: 20, nextCursor: null },
        },
      }),
    });
    expect(await screen.findByText(/2 of 3 assessed challenges passed/)).toHaveTextContent(
      'Not claimed by the student',
    );
    expect(screen.getByText('Not proctored.')).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: `Show passed challenges for ${DP.name}` });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(await screen.findByText('Coins')).toBeInTheDocument();
  });

  it('keeps claims apart from evidence, and shows what Demonstrated requires', async () => {
    open(`/employer/candidates/${ID}`, { [`GET /candidates/${ID}`]: () => ok(profile) });
    const skills = await screen.findByRole('region', { name: 'Skills' });
    expect(
      within(skills)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['Partially demonstrated', 'Claimed only, not verified']);
    // Only the assessable skill has requirements, and they come from the server.
    expect(within(skills).getAllByText('What Demonstrated requires')).toHaveLength(1);
    expect(skills).toHaveTextContent('Not met: 2 of 3');
  });

  it('says only that an unavailable candidate is unavailable', async () => {
    open(`/employer/candidates/${ID}`, {
      [`GET /candidates/${ID}`]: () => fail(404, 'NOT_FOUND'),
    });
    expect(
      await screen.findByText('This candidate is not available.', { exact: false }),
    ).toBeInTheDocument();
  });
});
