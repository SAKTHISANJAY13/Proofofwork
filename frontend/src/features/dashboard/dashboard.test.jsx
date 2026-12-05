import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearCookies, employer, fail, ok } from '../../test/fakeBackend.js';
import { renderApp } from '../../test/renderApp.jsx';
import {
  claimOf,
  CPP,
  DP,
  evidenceEntry,
  GIT,
  installStudentBackend,
  makeProfile,
  NOT_PENDING,
  skill,
} from '../../test/studentBackend.js';
import { summary } from '../../test/submissionBackend.js';

beforeEach(clearCookies);

const SORTING = skill('s-sort', 'Sorting', { kind: 'TOPIC', assessable: true });

const facts = (over = {}) => ({
  assessed: 2,
  passed: 1,
  passedMediumOrHard: 0,
  stale: false,
  ...over,
});

const evidence =
  (skills, over = {}) =>
  () =>
    ok({
      rulesVersion: 'v1',
      calculation: NOT_PENDING,
      disclaimer: 'Not proctored.',
      totals: { claimed: 0, assessed: 0, demonstrated: 0, passedChallenges: 0 },
      skills,
      ...over,
    });

const recent = (items) => () => ({
  status: 200,
  data: { data: items, meta: { limit: 5, nextCursor: null } },
});

const complete = () =>
  makeProfile({
    completion: {
      percent: 100,
      items: [{ key: 'headline', label: 'Add a headline', done: true }],
    },
  });

const region = (name) => screen.findByRole('region', { name });
const open = async () => {
  const view = renderApp('/student');
  await screen.findByRole('heading', { name: 'Student workspace' });
  return view;
};
const stepLinks = async () => {
  const section = await region('Next steps');
  await waitFor(() => expect(within(section).queryByRole('status')).toBeNull());
  return within(section)
    .queryAllByRole('link')
    .map((a) => [a.textContent, a.getAttribute('href')]);
};
const figure = async (label) =>
  within(await region('Overview'))
    .getByText(label)
    .parentElement.querySelector('dd').textContent;

describe('student dashboard', () => {
  it('asks only for the signed-in student’s data, with a bounded history', async () => {
    const fake = installStudentBackend();
    await open();
    await region('Profile completion');
    const read = fake.calls.filter((c) => !c.path.startsWith('/auth'));
    expect(new Set(read.map((c) => `${c.method} ${c.path}`))).toEqual(
      new Set([
        'GET /students/me/profile',
        'GET /evidence/me',
        'GET /submissions',
        'GET /insights/me',
      ]),
    );
    expect(read.find((c) => c.path === '/submissions').params).toEqual({ limit: 5 });
  });

  it('shows empty states for a new account', async () => {
    installStudentBackend();
    await open();
    expect(await screen.findByText(/You haven’t submitted anything yet/)).toBeInTheDocument();
    expect(await screen.findByText(/No skills yet/)).toBeInTheDocument();
    expect(await figure('Challenges passed')).toBe('0');
    expect(screen.queryByText(/Last submission/)).toBeNull();
  });

  it('shows at most three rule-based suggestions and no AI text', async () => {
    const suggestion = (n) => ({
      slug: `c${n}`,
      title: `Challenge ${n}`,
      version: 1,
      difficulty: 'EASY',
      skills: [{ slug: 'sorting', name: 'Sorting' }],
      reason: `Reason ${n}`,
      evidence: 'Nothing assessed yet',
    });
    installStudentBackend({
      routes: {
        'GET /insights/me': () =>
          ok({
            calculation: NOT_PENDING,
            skills: [],
            recommendations: [1, 2, 3, 4].map(suggestion),
            ai: { state: 'CURRENT', analysis: { summary: 'AI words', recommendations: [] } },
          }),
      },
    });
    await open();
    const section = await region('Suggested challenges');
    expect(await within(section).findByRole('link', { name: 'Challenge 3' })).toHaveAttribute(
      'href',
      '/challenges/c3',
    );
    expect(within(section).queryByRole('link', { name: 'Challenge 4' })).toBeNull();
    expect(screen.queryByText('AI words')).toBeNull();
    // The sidebar is the only copy of the page links.
    expect(screen.queryByRole('navigation', { name: 'Dashboard' })).toBeNull();
  });

  it('shows the server’s numbers and keeps claimed, assessed and demonstrated apart', async () => {
    installStudentBackend({
      routes: {
        'GET /evidence/me': evidence([], {
          totals: { claimed: 7, assessed: 4, demonstrated: 2, passedChallenges: 9 },
        }),
      },
    });
    await open();
    await screen.findByText('9');
    expect(await figure('Profile complete')).toBe('60%');
    expect(await figure('Skills claimed')).toBe('7');
    expect(await figure('Skills assessed')).toBe('4');
    expect(await figure('Skills demonstrated')).toBe('2');
    expect(await figure('Challenges passed')).toBe('9');
  });

  it('groups skills by the server’s status and labels what is only claimed', async () => {
    const unmet = [{ key: 'UNIQUE_PASSED', required: 3, actual: 1, met: false }];
    installStudentBackend({
      routes: {
        'GET /evidence/me': evidence([
          evidenceEntry(GIT),
          evidenceEntry(DP, { status: 'ASSESSED', evidence: facts({ passed: 0 }) }),
          evidenceEntry(CPP, { status: 'DEMONSTRATED', evidence: facts({ passed: 4 }) }),
          evidenceEntry(SORTING, {
            claimed: false,
            status: 'PARTIALLY_DEMONSTRATED',
            evidence: facts(),
            requirements: unmet,
          }),
        ]),
      },
    });
    await open();
    const section = await region('Skill evidence');
    await within(section).findByText('Not proctored.');
    expect(
      within(section)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['Demonstrated', 'Partially demonstrated', 'Assessed', 'Claimed']);
    const row = (name) => within(section).getByText(name).closest('li');
    expect(row('Git')).toHaveTextContent('Claimed by you');
    expect(row('Git')).toHaveTextContent('Not yet assessable');
    expect(row('Sorting')).toHaveTextContent('Not claimed');
    expect(row('Sorting')).toHaveTextContent('Demonstrated needs 3 different challenges');
    expect(within(section).getByRole('link', { name: 'View evidence for C++' })).toHaveAttribute(
      'href',
      '/student/skills/s-cpp',
    );
  });

  it('says a first result is still being counted, before there is any skill to show', async () => {
    installStudentBackend({
      routes: {
        'GET /evidence/me': evidence([], {
          calculation: { pending: true, delayed: false, calculatedAt: null },
        }),
      },
    });
    await open();
    const section = await region('Skill evidence');
    expect(
      await within(section).findByText(/still being added to your evidence/),
    ).toBeInTheDocument();
    expect(within(section).queryByText(/No skills yet/)).toBeNull();
  });

  it('says when evidence is still being updated, and holds skill suggestions back', async () => {
    installStudentBackend({
      profile: complete(),
      routes: {
        'GET /submissions': recent([summary({ state: 'COMPLETED', verdict: 'ACCEPTED' })]),
        'GET /evidence/me': evidence([evidenceEntry(DP, { available: 3 })], {
          calculation: { pending: true, delayed: false, calculatedAt: null },
        }),
      },
    });
    await open();
    expect(await screen.findByText(/still being added to your evidence/)).toBeInTheDocument();
    expect(await stepLinks()).toEqual([]);
    expect(await screen.findByText('Nothing is waiting for you right now.')).toBeInTheDocument();
  });

  it('shows a verdict only for completed work', async () => {
    const at = (n, over) =>
      summary({
        id: String(n).repeat(24),
        challenge: { slug: `c${n}`, title: `Challenge ${n}`, status: 'PUBLISHED' },
        ...over,
      });
    installStudentBackend({
      routes: {
        'GET /submissions': recent([
          at(1, { state: 'QUEUED' }),
          at(2, { state: 'PROCESSING' }),
          at(3, { state: 'INTERNAL_ERROR' }),
          at(4, { state: 'COMPLETED', verdict: 'WRONG_ANSWER' }),
        ]),
      },
    });
    await open();
    const list = await screen.findByRole('list', { name: 'Recent submissions' });
    const [queued, processing, notProcessed, wrong] = within(list).getAllByRole('link');
    expect(queued).toHaveTextContent('Queued');
    expect(processing).toHaveTextContent('Processing');
    expect(notProcessed).toHaveTextContent('Not processed');
    for (const link of [queued, processing, notProcessed]) {
      expect(link.textContent).not.toMatch(/Accepted|Wrong|Completed/);
    }
    expect(wrong).toHaveTextContent(/wrong answer/i);
    expect(queued).toHaveAttribute('href', `/submissions/${'1'.repeat(24)}`);
  });

  it('refreshes unfinished results on request', async () => {
    let state = { state: 'QUEUED' };
    installStudentBackend({ routes: { 'GET /submissions': () => recent([summary(state)])() } });
    await open();
    const button = await screen.findByRole('button', { name: 'Refresh results' });
    state = { state: 'COMPLETED', verdict: 'ACCEPTED' };
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Refresh results' })).toBeNull(),
    );
    expect(screen.getByRole('list', { name: 'Recent submissions' })).toHaveTextContent('Accepted');
  });

  it('links unfinished profile items and reports visibility as the server does', async () => {
    installStudentBackend({
      profile: makeProfile({
        visibility: { discoverable: true, publicLink: { active: true, createdAt: null } },
      }),
    });
    await open();
    const completion = await region('Profile completion');
    expect(
      within(completion).getByRole('link', { name: 'Claim at least 3 skills' }),
    ).toHaveAttribute('href', '/student/profile#skills');
    expect(within(completion).queryByRole('link', { name: 'Add a headline' })).toBeNull();
    const visibility = await region('Visibility');
    expect(visibility).toHaveTextContent('Employer discovery: on');
    expect(visibility).toHaveTextContent('through skills you have evidence for');
    expect(visibility).toHaveTextContent('Public link: active');
  });

  it('never claims a hidden profile can be found', async () => {
    installStudentBackend();
    await open();
    const visibility = await region('Visibility');
    expect(visibility).toHaveTextContent('Employer discovery: off');
    expect(visibility).toHaveTextContent('Employers can’t find you.');
    expect(visibility).toHaveTextContent('Public link: none');
  });

  it('lets one part fail and retry without losing the rest', async () => {
    let broken = true;
    installStudentBackend({
      routes: {
        'GET /evidence/me': () =>
          broken ? fail(500, 'INTERNAL', 'Something went wrong.') : evidence([])(),
      },
    });
    await open();
    const section = await region('Skill evidence');
    await within(section).findByText("Couldn't load your skill evidence");
    expect(await region('Profile completion')).toBeInTheDocument();
    expect(await figure('Skills claimed')).toBe('–Unavailable');
    broken = false;
    fireEvent.click(within(section).getByRole('button', { name: 'Try again' }));
    expect(await within(section).findByText(/No skills yet/)).toBeInTheDocument();
  });

  it('shows placeholders while loading', async () => {
    const never = () => new Promise(() => {});
    installStudentBackend({
      routes: {
        'GET /students/me/profile': never,
        'GET /evidence/me': never,
        'GET /submissions': never,
      },
    });
    await open();
    for (const label of [
      'Loading your skill evidence…',
      'Loading your recent submissions…',
      'Loading your profile…',
      'Working out your next steps…',
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(await figure('Skills claimed')).toBe('–Loading');
  });

  // The line arrives after the page: its space is kept so that nothing below moves.
  it('keeps the place of the last-submission line while there is nothing to put in it', async () => {
    installStudentBackend();
    await open();
    await screen.findByText(/You haven’t submitted anything yet/);
    const title = screen.getByRole('heading', { name: 'Student workspace' });
    expect(title.nextElementSibling).toBeEmptyDOMElement();
    expect(title.nextElementSibling).toHaveClass('min-h-5');
  });

  it('is not for employers, and asks for nothing on their behalf', async () => {
    const fake = installStudentBackend({ user: employer });
    const { router } = renderApp('/student');
    await waitFor(() => expect(router.state.location.pathname).not.toBe('/student'));
    expect(fake.count('GET /evidence/me')).toBe(0);
    expect(fake.count('GET /submissions')).toBe(0);
  });

  it('opens the profile at the section a link names', async () => {
    const seen = [];
    Element.prototype.scrollIntoView = function () {
      seen.push(this.id);
    };
    installStudentBackend({ claims: [claimOf(GIT)] });
    renderApp('/student/profile#skills');
    await waitFor(() => expect(seen).toContain('skills'));
    delete Element.prototype.scrollIntoView;
  });
});

describe('next steps', () => {
  it('starts a new, unverified account with verification, a challenge and the profile', async () => {
    installStudentBackend({ profile: makeProfile({ emailVerified: false }) });
    await open();
    expect(await stepLinks()).toEqual([
      ['Verify your email so you can submit code', '/settings/security'],
      ['Solve your first challenge', '/challenges'],
      ['Write a short bio (at least 50 characters)', '/student/profile#basic'],
    ]);
  });

  it('points at a retry, then at the latest result that wasn’t accepted', async () => {
    installStudentBackend({
      profile: complete(),
      routes: {
        'GET /submissions': recent([
          summary({ id: 'a'.repeat(24), state: 'INTERNAL_ERROR', canRetry: true }),
          summary({ id: 'b'.repeat(24), state: 'COMPLETED', verdict: 'WRONG_ANSWER' }),
        ]),
      },
    });
    await open();
    expect((await stepLinks()).map(([, to]) => to)).toEqual([
      `/submissions/${'a'.repeat(24)}`,
      `/submissions/${'b'.repeat(24)}`,
    ]);
  });

  it.each([
    ['a challenge is left', { available: 3, evidence: facts() }, '/challenges?skill=s-sort'],
    ['nothing was tried', { available: 1, evidence: null }, '/challenges?skill=s-sort'],
    ['every available one was tried', { available: 2, evidence: facts() }, null],
    ['none is available', { available: 0, evidence: null }, null],
    ['it is demonstrated', { available: 9, status: 'DEMONSTRATED', evidence: facts() }, null],
    ['it is retired', { available: 3, skill: { ...SORTING, active: false } }, null],
    ['it can’t be assessed', { available: 3, skill: GIT }, null],
  ])('suggests a skill only when it should: %s', async (_name, over, expected) => {
    installStudentBackend({
      profile: complete(),
      routes: {
        'GET /submissions': recent([summary({ state: 'COMPLETED', verdict: 'ACCEPTED' })]),
        'GET /evidence/me': evidence([evidenceEntry(SORTING, over)]),
      },
    });
    await open();
    expect((await stepLinks()).map(([, to]) => to)).toEqual(expected ? [expected] : []);
  });

  it('sends a language to the whole explorer', async () => {
    installStudentBackend({
      profile: complete(),
      routes: {
        'GET /submissions': recent([summary({ state: 'COMPLETED', verdict: 'ACCEPTED' })]),
        'GET /evidence/me': evidence([evidenceEntry(CPP, { available: 2 })]),
      },
    });
    await open();
    expect(await stepLinks()).toEqual([['Try a challenge for C++', '/challenges']]);
  });
});
