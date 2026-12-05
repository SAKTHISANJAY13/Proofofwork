import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../../test/renderApp.jsx';
import { NETWORK_ERROR, employer, fail, student, ok } from '../../../test/fakeBackend.js';
import {
  DSA,
  TOPICS,
  adminChallenge,
  installAdminChallenges,
  testRow,
  version,
} from '../../../test/challengeBackend.js';

/** The administrator's challenge pages. */
afterEach(() => vi.restoreAllMocks());

const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const confirming = (answer = true) => vi.spyOn(window, 'confirm').mockReturnValue(answer);
const writes = (fake) => fake.calls.filter((c) => c.method !== 'GET' && c.path !== '/auth/csrf');
const OVERVIEW = '/admin/challenges/c1';
const STALE = () => fail(409, 'STALE_REVISION', 'This challenge changed after you opened it.');

async function open(path, options) {
  const fake = installAdminChallenges(options);
  const utils = renderApp(path);
  await screen.findByRole('heading', { level: 1 });
  return { fake, ...utils };
}
async function overview(options) {
  const result = await open(OVERVIEW, options);
  await screen.findByRole('region', { name: 'Publishing' });
  return result;
}

describe('access', () => {
  it.each([
    ['a student', student],
    ['an employer', employer],
  ])('%s is sent away from every admin challenge page', async (_label, user) => {
    for (const path of ['', '/new', '/c1', '/c1/edit', '/c1/tests/new', '/c1/versions/1']) {
      const fake = installAdminChallenges({ user });
      const { router, unmount } = renderApp(`/admin/challenges${path}`);
      await waitFor(() => expect(router.state.location.pathname).not.toMatch(/^\/admin/));
      expect(fake.calls.some((c) => c.path.startsWith('/admin'))).toBe(false);
      unmount();
    }
  });

  it('gives administrators a navigation link', async () => {
    await open('/admin');
    const nav = screen.getByRole('navigation', { name: 'Administration' });
    expect(within(nav).getByRole('link', { name: 'Challenges' })).toHaveAttribute(
      'href',
      '/admin/challenges',
    );
  });
});

describe('list', () => {
  it('shows every challenge with its status and versions', async () => {
    await open('/admin/challenges');
    const link = await screen.findByRole('link', { name: /Sum Two Numbers/ });
    expect(link).toHaveAttribute('href', OVERVIEW);
    expect(link).toHaveTextContent('v1 not published');
    expect(link).toHaveTextContent('Draft');
    expect(screen.getByRole('link', { name: 'New challenge' })).toHaveAttribute(
      'href',
      '/admin/challenges/new',
    );
  });

  it('filters by status, difficulty and topic, in the address', async () => {
    const { fake, router } = await open('/admin/challenges');
    await screen.findByRole('link', { name: /Sum Two/ });
    type('Status', 'ARCHIVED');
    type('Difficulty', 'HARD');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Strings' }));
    await waitFor(() =>
      expect(fake.calls.filter((c) => c.path === '/admin/challenges').at(-1).uri).toBe(
        '/api/admin/challenges?difficulty=HARD&skill=strings&status=ARCHIVED',
      ),
    );
    expect(router.state.location.search).toContain('status=ARCHIVED');
  });

  it('says when there are none', async () => {
    await open('/admin/challenges', {
      routes: {
        'GET /admin/challenges': () => ({
          status: 200,
          data: { data: [], meta: { nextCursor: null } },
        }),
      },
    });
    expect(await screen.findByText(/No challenges yet/)).toBeInTheDocument();
  });
});

describe('creating', () => {
  it('checks the title and address before sending', async () => {
    const { fake } = await open('/admin/challenges/new');
    type('Title', 'ab');
    type('Address (optional)', 'Not Valid');
    click('Create draft');
    expect(screen.getByText('Use at least 3 characters.')).toBeInTheDocument();
    expect(screen.getByText(/lowercase letters, digits and single hyphens/)).toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toHaveFocus();
    expect(writes(fake)).toHaveLength(0);
  });

  it('puts a taken address on the address field', async () => {
    await open('/admin/challenges/new', {
      routes: {
        'POST /admin/challenges': () =>
          fail(409, 'CONFLICT', 'Another challenge already uses this address.'),
      },
    });
    type('Title', 'Sum Two');
    type('Address (optional)', 'sum-two');
    click('Create draft');
    expect(await screen.findByText('Another challenge already uses this address.')).toBeVisible();
    expect(screen.getByLabelText('Address (optional)')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Address (optional)')).toHaveFocus();
  });

  it('creates a draft and opens it, without asking about leaving', async () => {
    const asked = confirming();
    const { fake, router } = await open('/admin/challenges/new');
    type('Title', 'Sum Two');
    type('Difficulty', 'MEDIUM');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Strings' }));
    click('Create draft');
    await waitFor(() => expect(router.state.location.pathname).toBe(OVERVIEW));
    expect(writes(fake)[0].body).toEqual({
      title: 'Sum Two',
      difficulty: 'MEDIUM',
      topicIds: ['s2'],
    });
    expect(asked).not.toHaveBeenCalled();
    expect(await screen.findByText('Created.')).toBeInTheDocument();
  });

  it('asks before leaving a half-written form', async () => {
    const asked = confirming(false);
    const { router } = await open('/admin/challenges/new');
    type('Title', 'Half');
    fireEvent.click(screen.getByRole('link', { name: 'All challenges' }));
    await waitFor(() => expect(asked).toHaveBeenCalled());
    expect(router.state.location.pathname).toBe('/admin/challenges/new');
  });
});

describe('overview and publishing', () => {
  it('lists what is missing and blocks publishing', async () => {
    await overview({
      challenge: adminChallenge('draft', {
        publishIssues: [
          { path: 'statement', message: 'Write the problem statement.' },
          { path: 'tests', message: 'Add at least one hidden test case.' },
        ],
      }),
    });
    expect(screen.getByText('Before version 1 can be published')).toBeInTheDocument();
    expect(screen.getByText('Write the problem statement.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish version 1' })).toBeDisabled();
  });

  it('publishes after confirming, with the revision shown', async () => {
    const asked = confirming(false);
    const { fake } = await overview();
    click('Publish version 1');
    expect(writes(fake)).toHaveLength(0);
    asked.mockReturnValue(true);
    click('Publish version 1');
    expect(await screen.findByText('Version 1 is published.')).toBeInTheDocument();
    expect(writes(fake)[0]).toMatchObject({ path: `${OVERVIEW}/publish`, body: { revision: 3 } });
    expect(screen.getByRole('button', { name: 'Start a new version' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish version 1' })).toBeNull();
  });

  it('sends the change note of a later version', async () => {
    confirming();
    const { fake } = await overview({
      challenge: adminChallenge('published', {
        draft: version({ number: 2 }),
        draftVersion: 2,
        publishIssues: [],
      }),
    });
    type('What changed (optional)', '  Fixed a test  ');
    click('Publish version 2');
    await waitFor(() => expect(writes(fake)).toHaveLength(1));
    expect(writes(fake)[0].body).toEqual({ revision: 3, changeNote: 'Fixed a test' });
  });

  it('reloads when someone else changed the challenge first', async () => {
    confirming();
    const { fake } = await overview({
      routes: { [`POST ${OVERVIEW}/publish`]: STALE },
    });
    fake.state.challenge = adminChallenge('draft', { title: 'Changed elsewhere', revision: 9 });
    click('Publish version 1');
    expect(await screen.findByText('Nothing was changed')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Changed elsewhere' })).toBeInTheDocument();
  });

  it.each([
    ['published', 'Start a new version', 'A new draft was started.', 'POST', '/draft', false],
    ['published', 'Archive', 'The challenge is archived.', 'POST', '/archive', true],
  ])('%s: %s', async (kind, button, message, method, path, asks) => {
    const asked = confirming();
    const { fake } = await overview({ challenge: adminChallenge(kind) });
    click(button);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(writes(fake)[0]).toMatchObject({
      method,
      path: `${OVERVIEW}${path}`,
      body: { revision: 3 },
    });
    expect(asked).toHaveBeenCalledTimes(asks ? 1 : 0);
  });

  it('warns before archiving would leave a skill with too few challenges', async () => {
    const asked = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { fake } = await overview({
      challenge: adminChallenge('published'),
      routes: {
        'GET /admin/evidence/challenges/c1/archive-impact': () =>
          ok({ requiredAvailable: 4, skills: ['Strings'] }),
      },
    });
    click('Archive');
    await waitFor(() => expect(asked).toHaveBeenCalled());
    expect(asked.mock.calls[0][0]).toContain('Strings would have fewer than 4 available');
    expect(writes(fake)).toHaveLength(0);
  });

  it('discards a draft after confirming', async () => {
    const asked = confirming();
    const { fake } = await overview({
      challenge: adminChallenge('published', {
        draft: version({ number: 2 }),
        draftVersion: 2,
        publishIssues: [],
      }),
    });
    expect(screen.queryByRole('button', { name: 'Delete challenge' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    click('Discard draft');
    expect(await screen.findByText('The draft was discarded.')).toBeInTheDocument();
    expect(asked.mock.calls[0][0]).toContain('Version 1 stays published');
    expect(writes(fake)[0]).toMatchObject({ method: 'DELETE', body: { revision: 3 } });
  });

  it('deletes a never-published challenge and returns to the list', async () => {
    confirming();
    const { fake, router } = await overview();
    expect(screen.queryByRole('button', { name: 'Discard draft' })).toBeNull();
    click('Delete challenge');
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/challenges'));
    expect(writes(fake)[0]).toMatchObject({ method: 'DELETE', path: OVERVIEW });
    expect(await screen.findByText('Sum Two Numbers was deleted.')).toBeInTheDocument();
  });

  it('offers nothing for an archived challenge', async () => {
    await overview({ challenge: adminChallenge('archived') });
    expect(screen.getByText(/Archived on/)).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Publishing' })).queryByRole('button'),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove test/ })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Add a test case' })).toBeNull();
  });

  it('shows versions, validation state and history', async () => {
    await overview({
      challenge: adminChallenge('published', {
        history: [
          { action: 'CHALLENGE_TESTS_CHANGED', change: 'added', version: 1, at: '2026-11-19' },
          { action: 'CHALLENGE_PUBLISHED', change: null, version: 1, at: '2026-11-20' },
        ],
      }),
    });
    expect(screen.getByRole('region', { name: 'Versions' })).toHaveTextContent('Not validated');
    const history = screen.getByRole('region', { name: 'History' });
    expect(history).toHaveTextContent('Added a test case · version 1');
    expect(history).toHaveTextContent('Published · version 1');
  });

  it('explains a missing challenge, and retries a failed load', async () => {
    let broken = true;
    installAdminChallenges({
      routes: { [`GET ${OVERVIEW}`]: () => (broken ? NETWORK_ERROR : fail(404, 'NOT_FOUND')) },
    });
    renderApp(OVERVIEW);
    expect(await screen.findByText("Couldn't load the challenge")).toBeInTheDocument();
    broken = false;
    click('Try again');
    expect(await screen.findByText(/doesn't exist, or was deleted/)).toBeInTheDocument();
  });
});

describe('test case list', () => {
  const tests = () =>
    within(screen.getByRole('list', { name: 'Test cases' })).getAllByRole('listitem');

  it('reorders with the keyboard-reachable buttons, keeping focus', async () => {
    const { fake } = await overview();
    expect(screen.getByRole('button', { name: 'Move test 1 up' })).toBeDisabled();
    const down = screen.getByRole('button', { name: 'Move test 1 down' });
    down.focus();
    fireEvent.click(down);
    await waitFor(() => expect(tests()[0]).toHaveTextContent('Hidden'));
    expect(writes(fake)[0]).toMatchObject({
      path: `${OVERVIEW}/draft/test-order`,
      body: { revision: 3, testIds: ['t2', 't1'] },
    });
    // The moved test is now last, so focus goes to its other button.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Move test 2 up' })).toHaveFocus(),
    );
  });

  it('removes a test only after confirming', async () => {
    const asked = confirming(false);
    const { fake } = await overview();
    click('Remove test 2');
    expect(writes(fake)).toHaveLength(0);
    asked.mockReturnValue(true);
    click('Remove test 2');
    await waitFor(() => expect(writes(fake)).toHaveLength(1));
    expect(writes(fake)[0]).toMatchObject({
      method: 'DELETE',
      path: `${OVERVIEW}/draft/tests/t2`,
      body: { revision: 3 },
    });
  });

  it('explains a refused change', async () => {
    confirming();
    await overview({ routes: { [`DELETE ${OVERVIEW}/draft/tests/t2`]: STALE } });
    click('Remove test 2');
    expect(await screen.findByText('Nothing was changed')).toBeInTheDocument();
  });
});

describe('editing the draft', () => {
  async function editor(options) {
    const result = await open(`${OVERVIEW}/edit`, options);
    await screen.findByRole('form', { name: 'Edit the draft' });
    return result;
  }

  it('sends only what changed, with the revision', async () => {
    const asked = confirming(false);
    const { fake, router } = await editor();
    type('Title', 'Add Two');
    type('Time limit (ms)', '2000');
    type('Source code', 'int main() {}');
    click('Save draft');
    expect(await screen.findByText('Draft saved.')).toBeInTheDocument();
    expect(writes(fake)[0]).toMatchObject({ method: 'PATCH', path: `${OVERVIEW}/draft` });
    expect(writes(fake)[0].body).toEqual({
      revision: 3,
      title: 'Add Two',
      limits: { timeLimitMs: 2000 },
      referenceSolution: { language: 'cpp17', sourceCode: 'int main() {}' },
    });
    // Saved: leaving asks nothing.
    fireEvent.click(screen.getAllByRole('link', { name: 'Back to the challenge' })[0]);
    await waitFor(() => expect(router.state.location.pathname).toBe(OVERVIEW));
    expect(asked).not.toHaveBeenCalled();
  });

  it('sends nothing when nothing changed', async () => {
    const { fake } = await editor();
    click('Save draft');
    expect(screen.getByText('Nothing to save.')).toBeInTheDocument();
    expect(writes(fake)).toHaveLength(0);
  });

  it('checks limits before sending', async () => {
    const { fake } = await editor();
    type('Time limit (ms)', '50');
    type('Memory limit (MB)', '');
    click('Save draft');
    expect(screen.getByText('Enter a whole number from 100 to 5000.')).toBeInTheDocument();
    expect(screen.getByText('Enter a whole number from 16 to 512.')).toBeInTheDocument();
    expect(writes(fake)).toHaveLength(0);
  });

  it("puts the server's field errors on their fields", async () => {
    await editor({
      routes: {
        [`PATCH ${OVERVIEW}/draft`]: () =>
          fail(400, 'VALIDATION_ERROR', 'Request validation failed', [
            { path: 'limits.timeLimitMs', message: 'Too slow.' },
            { path: 'referenceSolution.sourceCode', message: 'Remove control characters.' },
          ]),
      },
    });
    type('Time limit (ms)', '2000');
    click('Save draft');
    expect(await screen.findByText('Too slow.')).toBeInTheDocument();
    expect(screen.getByLabelText('Source code')).toHaveAttribute('aria-invalid', 'true');
  });

  it('locks the address and difficulty once published', async () => {
    await editor({
      challenge: adminChallenge('published', {
        draft: version({ number: 2 }),
        draftVersion: 2,
        publishIssues: [],
      }),
    });
    expect(screen.getByLabelText('Address')).toBeDisabled();
    expect(screen.getByLabelText('Difficulty')).toBeDisabled();
  });

  it('keeps a retired topic visible, and sends topics only when changed', async () => {
    const retired = { id: 's9', slug: 'old', name: 'Old Topic', kind: 'TOPIC', active: false };
    const { fake } = await editor({
      challenge: adminChallenge('draft', { draft: version({ skills: [retired, DSA] }) }),
    });
    const box = await screen.findByRole('checkbox', { name: 'Old Topic (retired)' });
    expect(box).toBeChecked();
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('checkbox', { name: TOPICS[0].name }));
    click('Save draft');
    await waitFor(() => expect(writes(fake)).toHaveLength(1));
    expect(writes(fake)[0].body).toEqual({ revision: 3, topicIds: ['s1'] });
  });

  it('previews Markdown', async () => {
    await editor();
    click('Show the problem preview');
    expect(screen.getByText('sum').tagName).toBe('STRONG');
  });

  it('keeps the edits when someone else saved first, and names clashes', async () => {
    let refused = false;
    const { fake } = await editor({
      routes: {
        [`PATCH ${OVERVIEW}/draft`]: (call) => {
          if (refused) return { status: 200, data: { data: fake.state.challenge } };
          refused = true;
          // Someone else changed the title and the input text meanwhile.
          fake.state.challenge = adminChallenge('draft', {
            revision: 7,
            draft: version({ title: 'Their title', inputFormat: 'Their input.' }),
          });
          expect(call.body.revision).toBe(3);
          return STALE();
        },
      },
    });
    type('Title', 'My title');
    type('Output', 'My output.');
    click('Save draft');
    expect(
      await screen.findByText('Not saved yet: the draft changed after you opened it'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Someone else also changed: Title\./)).toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toHaveValue('My title');
    expect(screen.getByLabelText('Output')).toHaveValue('My output.');
    expect(screen.getByLabelText('Input')).toHaveValue('Their input.');

    click('Save draft');
    await waitFor(() => expect(writes(fake)).toHaveLength(2));
    // Only this person's changes, on the latest revision.
    expect(writes(fake)[1].body).toEqual({
      revision: 7,
      title: 'My title',
      outputFormat: 'My output.',
    });
  });

  it('asks before leaving unsaved edits', async () => {
    const asked = confirming(false);
    const { router } = await editor();
    type('Title', 'Unsaved');
    fireEvent.click(screen.getAllByRole('link', { name: 'Back to the challenge' })[0]);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    expect(router.state.location.pathname).toBe(`${OVERVIEW}/edit`);
  });

  it('says when there is no draft', async () => {
    await open(`${OVERVIEW}/edit`, { challenge: adminChallenge('published') });
    expect(await screen.findByText(/There's no draft to edit/)).toBeInTheDocument();
  });
});

describe('test case form', () => {
  const NEW = `${OVERVIEW}/tests/new`;
  async function form(path = NEW, options) {
    const result = await open(path, options);
    await screen.findByRole('form', { name: 'Test case' });
    return result;
  }

  it('adds a hidden test exactly as typed, without an explanation', async () => {
    const { fake, router } = await form();
    type('Input', ' 3\n1 2 3 \n');
    type('Expected output', '6\n');
    click('Add test case');
    await waitFor(() => expect(router.state.location.pathname).toBe(OVERVIEW));
    expect(writes(fake)[0].body).toEqual({
      revision: 3,
      visibility: 'HIDDEN',
      input: ' 3\n1 2 3 \n',
      expectedOutput: '6\n',
    });
    expect(await screen.findByText('The test case was added.')).toBeInTheDocument();
  });

  it('adds a public example with its explanation', async () => {
    const { fake } = await form();
    expect(screen.queryByLabelText('Explanation (optional)')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /Public example/ }));
    type('Input', '1');
    type('Explanation (optional)', 'Because.');
    click('Add test case');
    await waitFor(() => expect(writes(fake)).toHaveLength(1));
    expect(writes(fake)[0].body).toMatchObject({ visibility: 'PUBLIC', explanation: 'Because.' });
  });

  it('limits public data to 16 KB', async () => {
    const { fake } = await form();
    type('Input', 'x'.repeat(17_000));
    fireEvent.click(screen.getByRole('radio', { name: /Public example/ }));
    click('Add test case');
    expect(screen.getByText('A public test case can be at most 16 KB.')).toBeInTheDocument();
    expect(writes(fake)).toHaveLength(0);
  });

  it('loads data from a file, normalizing line endings', async () => {
    await form();
    const file = new File(['1 2\r\n3\r\n'], 'case.in', { type: 'text/plain' });
    fireEvent.change(screen.getByLabelText('Load input from a file'), {
      target: { files: [file] },
    });
    await waitFor(() => expect(screen.getByLabelText('Input')).toHaveValue('1 2\n3\n'));
  });

  it('refuses a file that is too large, without reading it', async () => {
    await form();
    const file = new File(['x'], 'huge.in');
    Object.defineProperty(file, 'size', { value: 3 * 1024 * 1024 });
    fireEvent.change(screen.getByLabelText('Load expected output from a file'), {
      target: { files: [file] },
    });
    expect(screen.getByText('That file is larger than 1 MB.')).toBeInTheDocument();
    expect(screen.getByLabelText('Expected output')).toHaveValue('');
  });

  it('edits an existing test, replacing it', async () => {
    const { fake } = await form(`${OVERVIEW}/tests/t1`);
    expect(screen.getByLabelText('Input')).toHaveValue('in t1\n');
    expect(screen.getByLabelText('Explanation (optional)')).toHaveValue('Because.');
    expect(screen.getByRole('button', { name: 'Save test case' })).toBeDisabled();
    type('Expected output', 'new\n');
    click('Save test case');
    await waitFor(() => expect(writes(fake)).toHaveLength(1));
    expect(writes(fake)[0]).toMatchObject({ method: 'PUT', path: `${OVERVIEW}/draft/tests/t1` });
  });

  it('keeps what was typed when the challenge changed, then saves on the new revision', async () => {
    let refused = false;
    const { fake } = await form(NEW, {
      routes: {
        [`POST ${OVERVIEW}/draft/tests`]: () => {
          if (refused) return { status: 201, data: { data: fake.state.challenge } };
          refused = true;
          fake.state.challenge = adminChallenge('draft', { revision: 8 });
          return STALE();
        },
      },
    });
    type('Input', 'precious');
    click('Add test case');
    expect(await screen.findByText(/Not saved yet/)).toBeInTheDocument();
    expect(screen.getByLabelText('Input')).toHaveValue('precious');
    click('Add test case');
    await waitFor(() => expect(writes(fake)).toHaveLength(2));
    expect(writes(fake)[1].body).toMatchObject({ revision: 8, input: 'precious' });
  });

  it('stops when the test being edited was replaced by someone else', async () => {
    const { fake } = await form(`${OVERVIEW}/tests/t1`, {
      routes: { [`PUT ${OVERVIEW}/draft/tests/t1`]: STALE },
    });
    fake.state.challenge = adminChallenge('draft', {
      draft: version({ tests: [testRow('t9', 1)] }),
    });
    type('Input', 'mine');
    click('Save test case');
    expect(await screen.findByText(/changed or removed after you opened it/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save test case' })).toBeDisabled();
    expect(screen.getByLabelText('Input')).toHaveValue('mine');
  });

  it("shows the server's refusal", async () => {
    await form(NEW, {
      routes: {
        [`POST ${OVERVIEW}/draft/tests`]: () =>
          fail(400, 'VALIDATION_ERROR', 'Request validation failed', [
            { path: 'input', message: 'Another test case already has this input.' },
          ]),
      },
    });
    type('Input', 'same');
    click('Add test case');
    expect(
      await screen.findByText('Another test case already has this input.'),
    ).toBeInTheDocument();
  });

  it('says when the test or the draft is gone', async () => {
    await open(`${OVERVIEW}/tests/gone`);
    expect(await screen.findByText(/no longer in the draft/)).toBeInTheDocument();
  });
});

describe('checking a published version', () => {
  const check = (over = {}) => ({
    status: 'FAILED',
    reason: 'COMPILATION_FAILED',
    compileOutput: 'main.cpp:1:1: error: <b>nope</b>',
    tests: [],
    maxCpuTimeMs: null,
    maxMemoryKb: null,
    slow: false,
    compiler: 'GNU g++ 14.2.0',
    finishedAt: '2026-11-21T10:00:00Z',
    ...over,
  });
  const published = (over) => {
    const challenge = adminChallenge('published');
    return { ...challenge, current: { ...challenge.current, ...over } };
  };
  const section = () => screen.findByRole('region', { name: 'Validation of version 1' });
  const VALIDATE = 'POST /admin/challenges/c1/versions/1/validate';

  it('says submissions wait until the solution passes, and asks for a check', async () => {
    const { fake } = await overview({
      challenge: published({}),
      routes: { [VALIDATE]: () => ({ status: 202, data: { data: { requested: true } } }) },
    });
    expect(await section()).toHaveTextContent('Not validated yet: submissions stay queued');
    expect(await section()).toHaveTextContent('It hasn’t been checked.');
    click('Check now');
    expect(await screen.findByText('Check requested')).toBeInTheDocument();
    expect(fake.count(VALIDATE)).toBe(1);
    expect(fake.calls.find((c) => c.method === 'POST').csrf).toBeTruthy();
  });

  it('says when a check can’t be requested', async () => {
    await overview({
      challenge: published({}),
      routes: {
        [VALIDATE]: () => fail(503, 'SERVICE_UNAVAILABLE', 'The check couldn’t be requested.'),
      },
    });
    await section();
    click('Check now');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Check requested')).toBeNull();
  });

  it('shows why a check failed, with the compiler’s messages as text', async () => {
    await overview({ challenge: published({ validation: check() }) });
    expect(await section()).toHaveTextContent('didn’t compile with GNU g++');
    expect(screen.getByLabelText('Compiler messages').textContent).toBe(
      'main.cpp:1:1: error: <b>nope</b>',
    );
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
  });

  it('shows a pass with each test, warning when it is close to the limit', async () => {
    await overview({
      challenge: published({
        validatedAt: '2026-11-21T10:00:00Z',
        validation: check({
          status: 'PASSED',
          reason: null,
          compileOutput: null,
          tests: [
            { number: 1, visibility: 'PUBLIC', verdict: 'ACCEPTED', cpuTimeMs: 0, memoryKb: 900 },
            { number: 2, visibility: 'HIDDEN', verdict: 'ACCEPTED', cpuTimeMs: 700, memoryKb: 950 },
          ],
          maxCpuTimeMs: 700,
          maxMemoryKb: 950,
          slow: true,
        }),
      }),
    });
    expect(await section()).toHaveTextContent('The last check passed.');
    expect(await section()).toHaveTextContent('Submissions are graded against it.');
    expect(await section()).toHaveTextContent('more than half the time limit');
    const rows = within(
      screen.getByRole('list', { name: 'Reference solution results' }),
    ).getAllByRole('listitem');
    expect(rows[1]).toHaveTextContent(/Test 2.*Hidden.*Accepted.*700 ms/);
  });

  it('isn’t offered for a challenge that was never published', async () => {
    await overview();
    expect(screen.queryByRole('region', { name: /Validation of version/ })).toBeNull();
  });
});

describe('a version', () => {
  it('shows its text and settings, and test data only when asked', async () => {
    const { fake } = await open(`${OVERVIEW}/versions/1`, {
      challenge: adminChallenge('published', {
        current: version({
          state: 'PUBLISHED',
          publishedAt: '2026-11-20T10:00:00Z',
          referenceSolution: { language: 'cpp17', sourceCode: 'int main() {}' },
        }),
      }),
    });
    await screen.findByRole('region', { name: 'Test cases' });
    expect(screen.getByText(/can't be changed/)).toBeInTheDocument();
    expect(screen.getByText('Not validated')).toBeInTheDocument();
    expect(screen.getByLabelText('C++17')).toHaveTextContent('int main() {}');
    const readTests = () => fake.calls.filter((c) => c.path.includes('/tests/'));
    expect(readTests()).toHaveLength(0);
    click('Show test 2');
    expect(await screen.findByLabelText('Test 2 input')).toHaveTextContent('in t2');
    expect(readTests()).toHaveLength(1);
    click('Hide test 2');
    expect(screen.queryByLabelText('Test 2 input')).toBeNull();
  });
});
