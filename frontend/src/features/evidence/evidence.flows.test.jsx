import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { NETWORK_ERROR, fail, ok } from '../../test/fakeBackend.js';
import {
  CPP,
  DP,
  GIT,
  NOT_PENDING,
  claimOf,
  evidenceEntry,
  installStudentBackend,
} from '../../test/studentBackend.js';

afterEach(() => vi.restoreAllMocks());

const facts = (over = {}) => ({
  assessed: 3,
  passed: 3,
  passedMediumOrHard: 1,
  lastAssessedAt: '2026-11-01T10:00:00Z',
  stale: false,
  ...over,
});
const requirements = (available) => [
  { key: 'UNIQUE_PASSED', required: 3, actual: 3, met: true },
  { key: 'PASSED_MEDIUM_OR_HARD', required: 1, actual: 1, met: true },
  { key: 'AVAILABLE_CHALLENGES', required: 4, actual: available, met: available >= 4 },
];
const partial = (skill, over = {}) =>
  evidenceEntry(skill, {
    status: 'PARTIALLY_DEMONSTRATED',
    evidence: facts(),
    available: 3,
    requirements: requirements(3),
    ...over,
  });
const summary = (skills, calculation = NOT_PENDING) =>
  ok({ rulesVersion: 'v1', calculation, disclaimer: 'Not proctored.', skills });

const item = (n, over = {}) => ({
  challenge: { title: `Challenge ${n}`, slug: `challenge-${n}`, open: true },
  difficulty: 'MEDIUM',
  versionNumber: 2,
  passed: true,
  verdict: 'ACCEPTED',
  attempts: 2,
  submissionId: String(n).repeat(24),
  submittedAt: '2026-11-01T10:00:00Z',
  completedAt: '2026-11-01T10:00:05Z',
  firstPassedAt: '2026-11-01T10:00:00Z',
  ...over,
});
const detail = (contributions, nextCursor = null, over = {}) => ({
  status: 200,
  data: {
    data: {
      ...partial(DP),
      calculation: NOT_PENDING,
      disclaimer: 'Not proctored.',
      contributions,
      ...over,
    },
    meta: { limit: 20, nextCursor },
  },
});
const DETAIL = `GET /evidence/me/skills/${DP.slug}`;

describe('the profile’s skills', () => {
  it('says where each skill stands, with the status the server gave', async () => {
    installStudentBackend({
      claims: [{ ...claimOf(DP), evidenceStatus: 'PARTIALLY_DEMONSTRATED' }, claimOf(GIT)],
      routes: {
        'GET /evidence/me': () =>
          summary([
            partial(DP),
            evidenceEntry(GIT),
            partial(CPP, {
              claimed: false,
              status: 'ASSESSED',
              evidence: facts({ assessed: 2, passed: 0, stale: true }),
            }),
          ]),
      },
    });
    renderApp('/student/profile');

    expect(await screen.findByText(/can't be Demonstrated/, { exact: false })).toHaveTextContent(
      "You have passed 3 unique challenges. This skill doesn't have 4 available challenges yet",
    );
    expect(screen.getByText('Partially demonstrated')).toBeInTheDocument();
    expect(screen.queryByText(/pass one more/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: `View evidence for ${DP.name}` })).toHaveAttribute(
      'href',
      `/student/skills/${DP.slug}`,
    );
    // Git can't be assessed: no sentence and no link.
    expect(
      screen.queryByRole('link', { name: `View evidence for ${GIT.name}` }),
    ).not.toBeInTheDocument();

    const unclaimed = screen.getByRole('heading', {
      name: 'Assessed but not claimed',
    }).parentElement;
    expect(unclaimed).toHaveTextContent('You have attempted 2 challenges and passed none yet.');
    expect(unclaimed).toHaveTextContent('over a year old');
  });

  it('shows that a result is still being counted, and refreshes', async () => {
    let pending = true;
    installStudentBackend({
      routes: {
        'GET /evidence/me': () => summary([], { ...NOT_PENDING, pending, delayed: pending }),
      },
    });
    renderApp('/student/profile');
    expect(await screen.findByText(/taking longer than usual/)).toBeInTheDocument();
    pending = false;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(screen.queryByText(/taking longer than usual/)).not.toBeInTheDocument(),
    );
  });

  it('keeps the claims readable if evidence can’t be loaded', async () => {
    installStudentBackend({
      claims: [claimOf(DP)],
      routes: { 'GET /evidence/me': () => NETWORK_ERROR },
    });
    renderApp('/student/profile');
    expect(await screen.findByText("Couldn't load your evidence details")).toBeInTheDocument();
    // The picker lists the same name, so look among the claims only.
    const claimed = (await screen.findByRole('heading', { name: 'Your claimed skills' }))
      .parentElement;
    expect(within(claimed).getByText(DP.name)).toBeInTheDocument();
  });
});

describe('/student/skills/:slug', () => {
  const open = (routes) => {
    const fake = installStudentBackend({ routes });
    renderApp(`/student/skills/${DP.slug}`);
    return fake;
  };

  it('lists the requirements and the work, a page at a time', async () => {
    const fake = open({
      [DETAIL]: (call) =>
        call.params.cursor
          ? detail([item(2, { passed: false, verdict: 'WRONG_ANSWER' })])
          : detail([item(1)], 'next'),
    });
    expect(await screen.findByRole('heading', { level: 1, name: DP.name })).toBeInTheDocument();
    expect(screen.getByText('Not met: 3 of 4')).toBeInTheDocument();
    expect(screen.getByText('Not proctored.')).toBeInTheDocument();
    const list = () => within(screen.getByRole('list', { name: 'Assessed challenges' }));
    expect(list().getByText('Counts as passed')).toBeInTheDocument();
    expect(
      list().getByRole('link', { name: 'Open your submission for Challenge 1' }),
    ).toHaveAttribute('href', `/submissions/${'1'.repeat(24)}`);

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Challenge 2')).toBeInTheDocument();
    expect(list().getByText('Counts as attempted')).toBeInTheDocument();
    expect(fake.calls.at(-1).params).toEqual({ cursor: 'next' });
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('has an empty state', async () => {
    open({ [DETAIL]: () => detail([], null, { status: 'CLAIMED', evidence: null }) });
    expect(
      await screen.findByText('Nothing has been assessed yet.', { exact: false }),
    ).toBeInTheDocument();
  });

  it('explains a skill with nothing of the student’s', async () => {
    open({ [DETAIL]: () => fail(404, 'NOT_FOUND') });
    expect(
      await screen.findByText('You have no claim or evidence for this skill.', { exact: false }),
    ).toBeInTheDocument();
  });

  it('offers to retry after a failure', async () => {
    let down = true;
    open({ [DETAIL]: () => (down ? NETWORK_ERROR : detail([item(1)])) });
    expect(await screen.findByText("Couldn't load this evidence")).toBeInTheDocument();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Challenge 1')).toBeInTheDocument();
  });
});
