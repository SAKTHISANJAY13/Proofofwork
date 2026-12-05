import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import {
  NETWORK_ERROR,
  baseRoutes,
  employer,
  fail,
  installFakeBackend,
} from '../../test/fakeBackend.js';
import { challengePage, installStudentChallenges, listItem } from '../../test/challengeBackend.js';
import { admin } from '../../test/organizationBackend.js';

/** The student explorer and challenge page. */
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const lastList = (fake) => fake.calls.filter((c) => c.path === '/challenges').at(-1);
const rows = () => within(screen.getByRole('list', { name: 'Challenges' })).getAllByRole('link');

const THREE = [
  listItem(),
  listItem({
    slug: 'longest-word',
    title: 'Longest Word',
    difficulty: 'MEDIUM',
    skills: [
      { slug: 'strings', name: 'Strings' },
      { slug: 'arrays-hashing', name: 'Arrays & Hashing' },
    ],
  }),
  listItem({ slug: 'hard-one', title: 'A Hard One', difficulty: 'HARD', skills: [] }),
];

describe('explorer', () => {
  it('lists published challenges with their difficulty and skills', async () => {
    const fake = installStudentChallenges({ items: THREE });
    renderApp('/challenges');
    expect(screen.queryByRole('list', { name: 'Challenges' })).toBeNull();
    expect(await screen.findByRole('link', { name: /Longest Word/ })).toHaveTextContent(
      /Strings · Arrays & Hashing.*Medium/,
    );
    expect(rows()).toHaveLength(3);
    expect(rows()[0]).toHaveAttribute('href', '/challenges/sum-two');
    expect(lastList(fake).uri).toBe('/api/challenges');
  });

  it('filters by difficulty, title and topics, keeping the filters in the address', async () => {
    const fake = installStudentChallenges({ items: THREE });
    const { router } = renderApp('/challenges');
    await screen.findByRole('link', { name: /A Hard One/ });

    type('Difficulty', 'MEDIUM');
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(router.state.location.search).toBe('?difficulty=MEDIUM');

    type('Search by title', '  longest ');
    // Typing alone sends nothing.
    expect(lastList(fake).params).toEqual({ difficulty: 'MEDIUM' });
    click('Search');
    await waitFor(() => expect(lastList(fake).params.q).toBe('longest'));

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Strings' }));
    await waitFor(() => expect(lastList(fake).params.skill).toEqual(['strings']));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Arrays & Hashing' }));
    // Repeated parameters, exactly as the API reads them.
    await waitFor(() =>
      expect(lastList(fake).uri).toBe(
        '/api/challenges?q=longest&difficulty=MEDIUM&skill=strings&skill=arrays-hashing',
      ),
    );
    expect(screen.getByText(/have all of these topics/)).toBeInTheDocument();
    expect(screen.getByText(/2 selected/)).toBeInTheDocument();
  });

  it('starts from the filters in the address, ignoring invalid ones', async () => {
    const fake = installStudentChallenges({ items: THREE });
    renderApp('/challenges?difficulty=EXTREME&q=word&skill=strings&skill=Bad%20One&status=DRAFT');
    await screen.findByRole('link', { name: /Longest Word/ });
    expect(lastList(fake).params).toEqual({ q: 'word', skill: ['strings'] });
    expect(screen.getByLabelText('Search by title')).toHaveValue('word');
    expect(screen.getByLabelText('Difficulty')).toHaveValue('');
    expect(await screen.findByRole('checkbox', { name: 'Strings' })).toBeChecked();
  });

  it('shows a chosen topic that is no longer offered, so it can be removed', async () => {
    installStudentChallenges({ items: THREE });
    const { router } = renderApp('/challenges?skill=old-topic');
    const box = await screen.findByRole('checkbox', { name: 'old-topic (retired)' });
    expect(screen.getByText('No challenges match these filters.')).toBeInTheDocument();
    fireEvent.click(box);
    expect(await screen.findByRole('link', { name: /Sum Two/ })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });

  it('keeps the topics open when the last one is unticked', async () => {
    installStudentChallenges({ items: THREE });
    const { router } = renderApp('/challenges?skill=strings');
    const box = await screen.findByRole('checkbox', { name: 'Strings' });
    const panel = box.closest('details');
    expect(panel).toHaveAttribute('open');
    fireEvent.click(box);
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(panel).toHaveAttribute('open');
  });

  it('explains an empty result, and clears the filters', async () => {
    installStudentChallenges({ items: THREE });
    const { router } = renderApp('/challenges?q=nothing');
    expect(await screen.findByText('No challenges match these filters.')).toBeInTheDocument();
    click('Clear filters');
    expect(await screen.findByRole('link', { name: /Sum Two/ })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
    expect(screen.getByLabelText('Search by title')).toHaveValue('');
  });

  it('says when nothing has been published', async () => {
    installStudentChallenges({ items: [] });
    renderApp('/challenges');
    expect(await screen.findByText('No challenges have been published yet.')).toBeInTheDocument();
  });

  it('offers a retry when loading fails', async () => {
    let broken = true;
    installStudentChallenges({
      routes: {
        'GET /challenges': () =>
          broken
            ? NETWORK_ERROR
            : { status: 200, data: { data: [listItem()], meta: { nextCursor: null } } },
      },
    });
    renderApp('/challenges');
    expect(await screen.findByText("Couldn't load challenges")).toBeInTheDocument();
    broken = false;
    click('Try again');
    expect(await screen.findByRole('link', { name: /Sum Two/ })).toBeInTheDocument();
  });

  it('loads more pages', async () => {
    const fake = installStudentChallenges({ items: THREE, pageSize: 2 });
    renderApp('/challenges');
    await screen.findByRole('link', { name: /Sum Two/ });
    expect(rows()).toHaveLength(2);
    click('Load more');
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(lastList(fake).params).toEqual({ cursor: '2' });
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('returns from a challenge to the same filters', async () => {
    installStudentChallenges({ items: THREE });
    const { router } = renderApp('/challenges?difficulty=EASY');
    fireEvent.click(await screen.findByRole('link', { name: /Sum Two/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sum Two Numbers' })).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: 'All challenges' }));
    await waitFor(() => expect(router.state.location.search).toBe('?difficulty=EASY'));
  });
});

describe('challenge page', () => {
  it('shows the text, limits, language and examples', async () => {
    installStudentChallenges();
    renderApp('/challenges/sum-two');
    await screen.findByRole('heading', { level: 1, name: 'Sum Two Numbers' });
    for (const name of ['Problem', 'Input', 'Output', 'Constraints', 'Examples']) {
      expect(screen.getByRole('region', { name })).toBeInTheDocument();
    }
    expect(screen.getByText('sum').tagName).toBe('STRONG');
    expect(screen.getByText('1500 ms per test')).toBeInTheDocument();
    expect(screen.getByText('128 MB')).toBeInTheDocument();
    expect(screen.getByText('Languages').nextSibling).toHaveTextContent('C++17');
    expect(screen.getByText('Version').nextSibling).toHaveTextContent('1');
    expect(screen.getByLabelText('Input 1').textContent).toBe('1 2\n');
    expect(screen.getByLabelText('Output 1').textContent).toBe('3\n');
    expect(screen.getByText('One plus two.')).toBeInTheDocument();
  });

  it('marks an empty example input', async () => {
    installStudentChallenges({
      pages: {
        'sum-two': challengePage({ examples: [{ input: '', output: '42', explanation: null }] }),
      },
    });
    renderApp('/challenges/sum-two');
    expect(await screen.findByText('(empty)')).toBeInTheDocument();
  });

  it.each([
    ['NOT_FOUND', 404, 'Challenge not found'],
    ['VALIDATION_ERROR', 400, 'Challenge not found'],
    ['GONE', 410, 'This challenge has been archived'],
  ])('explains %s without a retry', async (code, status, heading) => {
    installStudentChallenges({ routes: { 'GET /challenges/x': () => fail(status, code) } });
    renderApp('/challenges/x');
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('link', { name: 'All challenges' })).toBeInTheDocument();
  });

  it.each([
    ['a server error', () => fail(500, 'INTERNAL', 'boom'), 'Something went wrong on our side'],
    ['the read limit', () => fail(429, 'RATE_LIMITED'), 'Too many attempts'],
    ['a lost connection', () => NETWORK_ERROR, "Can't reach ProofWork"],
  ])('offers a retry after %s', async (_label, answer, message) => {
    installStudentChallenges({ routes: { 'GET /challenges/sum-two': answer } });
    renderApp('/challenges/sum-two');
    expect(await screen.findByText(new RegExp(message))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('challenge text is never run or fetched', () => {
  const HOSTILE = [
    '<script>window.pwned = 1</script>',
    '<img src="https://evil.example/a.png" onerror="window.pwned = 1">',
    '<iframe src="https://evil.example"></iframe>',
    '![tracker](https://evil.example/pixel.gif)',
    '[run](javascript:window.pwned=1)',
    '[data](data:text/html,<script>1</script>)',
    '[relative](/settings/security)',
    '[spaced](JaVaScRiPt:alert(1))',
    '<a href="javascript:alert(1)" onclick="alert(1)">raw</a>',
    '[safe](https://example.com/docs)',
    'Use std::vector<int> here.',
  ].join('\n\n');

  it('shows HTML as text, drops images and keeps only web links', async () => {
    installStudentChallenges({
      pages: {
        'sum-two': challengePage({
          statement: HOSTILE,
          constraints: HOSTILE,
          examples: [{ input: '<b>1</b>', output: '<img src=x>', explanation: HOSTILE }],
        }),
      },
    });
    renderApp('/challenges/sum-two');
    const problem = await screen.findByRole('region', { name: 'Problem' });
    const main = screen.getByRole('main');
    expect(main.querySelectorAll('script, img, iframe, object, embed, style')).toHaveLength(0);
    expect(main.querySelectorAll('[onclick], [onerror]')).toHaveLength(0);
    expect(window.pwned).toBeUndefined();

    const links = within(problem).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/docs']);
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
    expect(links[0]).toHaveAttribute('target', '_blank');
    // What was typed stays readable.
    expect(problem).toHaveTextContent('<script>window.pwned = 1</script>');
    expect(problem).toHaveTextContent('Use std::vector<int> here.');
    expect(screen.getByLabelText('Input 1').textContent).toBe('<b>1</b>');
  });

  // CommonMark only (P6-4): there is no table extension, so a table stays as typed.
  it('shows tables and unfinished Markdown as plain text', async () => {
    const statement = [
      '| a | b |\n| --- | --- |\n| 1 | 2 |',
      '[never closed](javascript:alert(1',
      '**unfinished',
      '```\nopen fence <script>window.pwned = 2</script>',
    ].join('\n\n');
    installStudentChallenges({ pages: { 'sum-two': challengePage({ statement }) } });
    renderApp('/challenges/sum-two');
    const problem = await screen.findByRole('region', { name: 'Problem' });
    expect(problem.querySelectorAll('table, script')).toHaveLength(0);
    expect(within(problem).queryAllByRole('link')).toEqual([]);
    expect(problem).toHaveTextContent('| a | b |');
    expect(problem).toHaveTextContent('**unfinished');
    expect(window.pwned).toBeUndefined();
  });
});

describe('who sees what', () => {
  it('sends signed-out visitors to sign in', async () => {
    installFakeBackend(baseRoutes());
    const { router } = renderApp('/challenges/sum-two');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?next=%2Fchallenges%2Fsum-two');
  });

  it.each([
    ['employer', employer],
    ['administrator', admin],
  ])('an %s can read challenges, through the same API', async (_label, user) => {
    const fake = installStudentChallenges({ user });
    renderApp('/challenges/sum-two');
    await screen.findByRole('heading', { level: 1, name: 'Sum Two Numbers' });
    expect(fake.calls.some((c) => c.path.startsWith('/admin'))).toBe(false);
  });

  it('gives students a header link, and never calls the admin API', async () => {
    const fake = installStudentChallenges();
    renderApp('/challenges');
    await screen.findByRole('link', { name: /Sum Two/ });
    const account = screen.getByRole('navigation', { name: 'Account' });
    expect(within(account).getByRole('link', { name: 'Challenges' })).toHaveAttribute(
      'href',
      '/challenges',
    );
    expect(fake.calls.some((c) => c.path.startsWith('/admin'))).toBe(false);
  });
});
