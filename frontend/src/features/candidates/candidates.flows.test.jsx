import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { NETWORK_ERROR, fail, ok } from '../../test/fakeBackend.js';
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
      evidence: {
        assessed: 3,
        passed: 2,
        passedByDifficulty: { EASY: 1, MEDIUM: 1, HARD: 0 },
        stale: false,
      },
    },
  ],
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

  it('explains that only approved organizations can search', async () => {
    open(
      `/employer/candidates?skill=${DP.slug}`,
      { 'GET /candidates': () => fail(403, 'ORG_NOT_ACTIVE') },
      { organization: makeOrg({ status: 'PENDING' }) },
    );
    expect(await screen.findByText(/approved organizations only/)).toBeInTheDocument();
    const tabs = screen.getByRole('navigation', { name: 'Organization' });
    expect(within(tabs).queryByRole('link', { name: 'Candidates' })).not.toBeInTheDocument();
  });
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

  it('says only that an unavailable candidate is unavailable', async () => {
    open(`/employer/candidates/${ID}`, {
      [`GET /candidates/${ID}`]: () => fail(404, 'NOT_FOUND'),
    });
    expect(
      await screen.findByText('This candidate is not available.', { exact: false }),
    ).toBeInTheDocument();
  });
});
