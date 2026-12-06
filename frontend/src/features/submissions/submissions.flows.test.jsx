import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { NETWORK_ERROR, employer, fail, noContent, ok, student } from '../../test/fakeBackend.js';
import { challengePage } from '../../test/challengeBackend.js';
import { admin } from '../../test/organizationBackend.js';
import {
  RETRY_ID,
  SUB_ID,
  detail,
  evaluated,
  failed,
  installStudentSubmissions,
  notCompiled,
  statusOf,
  summary,
} from '../../test/submissionBackend.js';
import { sessionEvents } from '../../services/http.js';
import { draftStore } from './draftStore.js';

beforeEach(() => draftStore.clear());
afterEach(() => vi.restoreAllMocks());

const CODE = 'int main() { return 42; } // zqDRAFTzq';
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const editor = () => screen.findByRole('textbox', { name: 'Source code' });
const write = async (value = CODE) => fireEvent.change(await editor(), { target: { value } });
const submitButton = () => screen.getByRole('button', { name: /^Submit version/ });
const sent = (fake) => fake.calls.filter((c) => c.method === 'POST' && c.path === '/submissions');
/** Is the browser told to warn before the tab closes? */
const warnsOnClose = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

describe('on a hosted build with code execution turned off', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('explains it and offers no way to submit, but keeps the history link', async () => {
    vi.stubEnv('VITE_CODE_EXECUTION', 'disabled');
    const fake = installStudentSubmissions();
    renderApp('/challenges/sum-two');
    const section = await screen.findByRole('region', { name: 'Your solution' });
    expect(within(section).getByRole('status')).toHaveTextContent(
      'Code execution is turned off in this hosted demo',
    );
    expect(section).not.toHaveTextContent('compiled with GNU g++');
    expect(screen.queryByRole('textbox', { name: 'Source code' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Submit version/ })).toBeNull();
    expect(
      within(section).getByRole('link', { name: 'Your submissions for this challenge' }),
    ).toBeTruthy();
    expect(sent(fake)).toHaveLength(0);
  });

  it('is off unless the build says so', async () => {
    vi.stubEnv('VITE_CODE_EXECUTION', 'enabled');
    installStudentSubmissions();
    renderApp('/challenges/sum-two');
    expect(await editor()).toBeInTheDocument();
    expect(screen.queryByText(/hosted demo/)).toBeNull();
  });
});

describe('submitting from the challenge page', () => {
  it('sends the code for the version shown and confirms it was saved, not graded', async () => {
    const fake = installStudentSubmissions({
      pages: { 'sum-two': challengePage({ version: 3 }) },
    });
    renderApp('/challenges/sum-two');
    const section = await screen.findByRole('region', { name: 'Your solution' });
    expect(section).toHaveTextContent('saved and queued, then compiled with GNU g++ (C++17)');
    expect(screen.getByRole('button', { name: 'Submit version 3' })).toBeDisabled();

    await write();
    click('Submit version 3');

    expect(await screen.findByText('Submission saved')).toBeInTheDocument();
    expect(section).toHaveTextContent('It is waiting to be evaluated.');
    // Saved is not judged.
    expect(section).not.toHaveTextContent(/accepted|passed|score|correct/i);
    expect(screen.getByRole('link', { name: 'View your submission' })).toHaveAttribute(
      'href',
      `/submissions/${SUB_ID}`,
    );
    expect(sent(fake).map((c) => c.body)).toEqual([
      {
        challenge: 'sum-two',
        version: 3,
        language: 'cpp17',
        sourceCode: CODE,
        requestId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4/),
      },
    ]);
    expect(sent(fake)[0].csrf).toBeTruthy();
    expect(await editor()).toHaveValue(CODE);
  });

  it('has a labelled language choice and a code box that doesn’t trap Tab', async () => {
    installStudentSubmissions();
    renderApp('/challenges/sum-two');
    const box = await editor();
    expect(screen.getByRole('combobox', { name: 'Language' })).toHaveValue('cpp17');
    expect(box).toHaveAttribute('autocomplete', 'off');
    expect(box).toHaveAttribute('spellcheck', 'false');
    expect(box).toHaveAccessibleDescription(/Kept in this tab only.*0 of 65,536 bytes/);
    // Nothing intercepts the keyboard.
    expect(fireEvent.keyDown(box, { key: 'Tab' })).toBe(true);
  });

  it('counts bytes and refuses code that is too large, before sending', async () => {
    const fake = installStudentSubmissions();
    renderApp('/challenges/sum-two');
    await write('é'.repeat(32_769));
    expect(await editor()).toHaveAccessibleDescription(/65,538 of 65,536 bytes/);
    expect(screen.getByText('Source code must be 64 KB or smaller.')).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
    await write('   \n  ');
    expect(submitButton()).toBeDisabled();
    fireEvent.submit(submitButton().closest('form'));
    expect(sent(fake)).toHaveLength(0);
  });

  describe('keyboard focus', () => {
    /** Press the button as a keyboard user: it holds focus when it is activated. */
    const pressSubmit = () => {
      submitButton().focus();
      click('Submit version 1');
    };
    async function openWith(answer) {
      installStudentSubmissions({ routes: { 'POST /submissions': answer } });
      renderApp('/challenges/sum-two');
      await write();
    }

    it('moves to the confirmation after success, and again for the next one', async () => {
      await openWith(() => ok(summary(), 202));
      for (let attempt = 0; attempt < 2; attempt += 1) {
        pressSubmit();
        const confirmation = (await screen.findByText('Submission saved')).closest('[tabindex]');
        await waitFor(() => expect(confirmation).toHaveFocus());
        expect(within(confirmation).getByRole('status')).toHaveTextContent('Submission saved');
        expect(
          within(confirmation).getByRole('link', { name: 'View your submission' }),
        ).toBeTruthy();
      }
    });

    it('stays on the button after a failure', async () => {
      await openWith(() => fail(500, 'INTERNAL'));
      pressSubmit();
      await screen.findByRole('alert');
      expect(submitButton()).toHaveFocus();
    });

    it('is not taken from somewhere the student has moved to meanwhile', async () => {
      let finish;
      await openWith(() => new Promise((resolve) => (finish = resolve)));
      pressSubmit();
      const history = screen.getByRole('link', { name: 'Your submissions for this challenge' });
      history.focus();
      await waitFor(() => expect(finish).toBeDefined());
      await act(async () => finish(ok(summary(), 202)));
      await screen.findByText('Submission saved');
      expect(history).toHaveFocus();
    });
  });

  it('sends once however often it is pressed while pending', async () => {
    let finish;
    const fake = installStudentSubmissions({
      routes: { 'POST /submissions': () => new Promise((resolve) => (finish = resolve)) },
    });
    renderApp('/challenges/sum-two');
    await write();
    click('Submit version 1');
    await waitFor(() => expect(submitButton()).toBeDisabled());
    expect(submitButton()).toHaveAttribute('aria-busy', 'true');
    expect(await editor()).toHaveAttribute('readonly');
    fireEvent.click(submitButton());
    fireEvent.submit(submitButton().closest('form'));
    await act(async () => finish(ok(summary(), 202)));
    expect(await screen.findByText('Submission saved')).toBeInTheDocument();
    expect(sent(fake)).toHaveLength(1);
  });

  it.each([
    ['a lost connection', NETWORK_ERROR],
    ['a server error', fail(500, 'INTERNAL')],
    ['an unavailable service', fail(503, 'SERVICE_UNAVAILABLE')],
  ])('after %s keeps the code and resends with the same request id', async (_name, answer) => {
    let next = answer;
    const fake = installStudentSubmissions({ routes: { 'POST /submissions': () => next } });
    renderApp('/challenges/sum-two');
    await write();
    click('Submit version 1');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /couldn’t confirm your submission.*won’t store it twice/i,
    );
    expect(await editor()).toHaveValue(CODE);
    expect(screen.queryByText('Submission saved')).toBeNull();

    next = ok(summary(), 202);
    click('Submit version 1');
    await screen.findByText('Submission saved');
    const [first, second] = sent(fake).map((c) => c.body.requestId);
    expect(second).toBe(first);
  });

  it('uses a new request id once the code changes, and after success', async () => {
    let next = NETWORK_ERROR;
    const fake = installStudentSubmissions({ routes: { 'POST /submissions': () => next } });
    renderApp('/challenges/sum-two');
    await write();
    click('Submit version 1');
    await screen.findByRole('alert');
    await write('int main() {}');
    next = ok(summary(), 202);
    click('Submit version 1');
    await screen.findByText('Submission saved');
    click('Submit version 1');
    await waitFor(() => expect(sent(fake)).toHaveLength(3));
    expect(new Set(sent(fake).map((c) => c.body.requestId)).size).toBe(3);
  });

  it('on CHALLENGE_UPDATED explains, loads the new version and keeps the code', async () => {
    let page = challengePage();
    const fake = installStudentSubmissions({
      routes: {
        'GET /challenges/sum-two': () => ok(page),
        'POST /submissions': ({ body }) =>
          body.version === 2
            ? ok(summary({ version: 2 }), 202)
            : fail(409, 'CHALLENGE_UPDATED', 'Updated', { currentVersion: 2 }),
      },
    });
    renderApp('/challenges/sum-two');
    await write();
    click('Submit version 1');
    expect(await screen.findByText('This challenge has been updated')).toBeInTheDocument();
    expect(screen.getByText(/Version 2 is now current/)).toBeInTheDocument();
    // Never resubmitted by itself.
    expect(sent(fake)).toHaveLength(1);

    page = challengePage({ version: 2, statement: 'The new statement.' });
    click('Show the new version');
    expect(await screen.findByText('The new statement.')).toBeInTheDocument();
    expect(await editor()).toHaveValue(CODE);
    expect(screen.queryByText('This challenge has been updated')).toBeNull();
    expect(sent(fake)).toHaveLength(1);
    click('Submit version 2');
    await screen.findByText('Submission saved');
    const [first, second] = sent(fake).map((c) => c.body);
    expect(second.version).toBe(2);
    expect(second.requestId).not.toBe(first.requestId);
  });

  it.each([
    [fail(410, 'GONE', 'Archived'), /has been archived/i],
    [fail(429, 'RATE_LIMITED'), /5 times a minute and 100 times a day/],
    [fail(403, 'EMAIL_NOT_VERIFIED', 'Please verify your email address first'), /verify your/i],
    [fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large'), /too large/],
  ])('explains a refusal and keeps the code (%#)', async (answer, message) => {
    installStudentSubmissions({ routes: { 'POST /submissions': () => answer } });
    renderApp('/challenges/sum-two');
    await write();
    click('Submit version 1');
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Your solution' })).toHaveTextContent(message),
    );
    expect(await editor()).toHaveValue(CODE);
  });

  it('shows the server’s message beside the code box', async () => {
    installStudentSubmissions({
      routes: {
        'POST /submissions': () =>
          fail(400, 'VALIDATION_ERROR', 'Request validation failed', [
            { path: 'sourceCode', message: 'Remove control characters.' },
          ]),
      },
    });
    renderApp('/challenges/sum-two');
    await write();
    click('Submit version 1');
    expect(await screen.findByText('Remove control characters.')).toBeInTheDocument();
    expect(await editor()).toHaveAttribute('aria-invalid', 'true');
    expect(await editor()).toHaveFocus();
  });

  it('asks an unverified student to verify instead of showing the editor', async () => {
    installStudentSubmissions({ user: { ...student, emailVerified: false } });
    renderApp('/challenges/sum-two');
    const section = await screen.findByRole('region', { name: 'Your solution' });
    expect(section).toHaveTextContent('Verify your email address to submit a solution.');
    expect(
      within(section).getByRole('button', { name: 'Resend verification email' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it.each([employer, admin])('shows nothing about submitting to $role', async (user) => {
    installStudentSubmissions({ user });
    renderApp('/challenges/sum-two');
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('region', { name: 'Your solution' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Submissions' })).toBeNull();
  });

  it.each(['/submissions', `/submissions/${SUB_ID}`, `/submissions/${SUB_ID}/challenge`])(
    'sends other roles away from %s without asking for it',
    async (path) => {
      const fake = installStudentSubmissions({ user: employer });
      const { router } = renderApp(path);
      await waitFor(() => expect(router.state.location.pathname).toBe('/employer'));
      expect(fake.calls.filter((c) => c.path.startsWith('/submissions'))).toEqual([]);
    },
  );
});

describe('unsubmitted code (P7-15)', () => {
  it('is kept in memory only, whatever the student does with it', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const open = vi.fn();
    vi.stubGlobal('indexedDB', { open });
    installStudentSubmissions({ routes: { 'POST /submissions': () => NETWORK_ERROR } });
    const { router } = renderApp('/challenges/sum-two');
    await write();
    click('Submit version 1');
    await screen.findByRole('alert');
    await act(() => router.navigate('/challenges'));

    expect(setItem).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(localStorage.length + sessionStorage.length).toBe(0);
    expect(document.cookie).not.toContain('zqDRAFTzq');
    expect(JSON.stringify(router.state.location)).not.toContain('zqDRAFTzq');
    vi.unstubAllGlobals();
  });

  it('is still there after visiting other pages', async () => {
    installStudentSubmissions();
    const { router } = renderApp('/challenges/sum-two');
    await write();
    await act(() => router.navigate('/submissions'));
    await screen.findByRole('heading', { name: 'Your submissions' });
    await act(() => router.navigate('/challenges/sum-two'));
    expect(await editor()).toHaveValue(CODE);
  });

  it('warns before the tab closes only while something is unsubmitted', async () => {
    installStudentSubmissions();
    renderApp('/challenges/sum-two');
    await editor();
    expect(warnsOnClose()).toBe(false);
    await write();
    expect(warnsOnClose()).toBe(true);
    click('Submit version 1');
    await screen.findByText('Submission saved');
    expect(warnsOnClose()).toBe(false);
    await write(`${CODE}\n// more`);
    expect(warnsOnClose()).toBe(true);
    await write('');
    expect(warnsOnClose()).toBe(false);
  });

  const signIn = (user) => ({
    'POST /auth/login': () => ok({ user }),
    'POST /auth/logout': () => noContent(),
  });

  async function logIn() {
    await screen.findByLabelText('Email');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a password here' } });
    click('Sign in');
  }

  it('survives an expired session when the same student signs in again', async () => {
    installStudentSubmissions({ routes: signIn(student) });
    const { router } = renderApp('/challenges/sum-two');
    await write();
    await act(async () => sessionEvents.dispatchEvent(new Event('expired')));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    await logIn();
    expect(await editor()).toHaveValue(CODE);
  });

  it('is not shown to another account after an expired session', async () => {
    installStudentSubmissions({ routes: signIn({ ...student, id: 'someone-else' }) });
    const { router } = renderApp('/challenges/sum-two');
    await write();
    await act(async () => sessionEvents.dispatchEvent(new Event('expired')));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    await logIn();
    expect(await editor()).toHaveValue('');
    expect(draftStore.hasUnsent()).toBe(false);
  });

  it.each([
    ['signed out in another tab', 'signed-out', false],
    ['changed in another tab, still signed in', 'changed', true],
  ])('is discarded only if the account %s', async (_name, message, kept) => {
    const fake = installStudentSubmissions();
    renderApp('/challenges/sum-two');
    await write();
    const checks = fake.count('GET /auth/me');
    const otherTab = new BroadcastChannel('proofwork-auth');
    await act(async () => otherTab.postMessage(message));
    await waitFor(() => expect(fake.count('GET /auth/me')).toBeGreaterThan(checks));
    expect(draftStore.hasUnsent()).toBe(kept);
    otherTab.close();
  });

  it('asks before signing out, then forgets it', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const fake = installStudentSubmissions({ routes: signIn(student) });
    const { router } = renderApp('/challenges/sum-two');
    await write();
    click('Sign out');
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('haven’t submitted'));
    expect(fake.count('POST /auth/logout')).toBe(0);
    expect(await editor()).toHaveValue(CODE);

    confirm.mockReturnValue(true);
    click('Sign out');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(draftStore.hasUnsent()).toBe(false);
    expect(warnsOnClose()).toBe(false);
  });
});

describe('history', () => {
  const rows = () => within(screen.getByRole('list', { name: 'Submissions' })).getAllByRole('link');
  const other = detail({
    id: 'c'.repeat(24),
    state: 'INTERNAL_ERROR',
    attempt: 2,
    challenge: { slug: 'longest-word', title: 'Longest Word', status: 'ARCHIVED' },
    version: 4,
  });

  it('shows the verdict and tests passed of an evaluated one', async () => {
    installStudentSubmissions({ records: [evaluated()] });
    renderApp('/submissions');
    await screen.findByRole('list', { name: 'Submissions' });
    expect(rows()[0]).toHaveTextContent(/Wrong answer.*3 of 5 tests passed/);
    expect(rows()[0]).not.toHaveTextContent('Completed');
  });

  it('lists submissions with title, version, language, state and attempt, without code', async () => {
    installStudentSubmissions({ records: [detail(), other] });
    renderApp('/submissions');
    await screen.findByRole('list', { name: 'Submissions' });
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toHaveTextContent(/Sum Two Numbers.*Version 1 · C\+\+17.*2026.*Queued/);
    expect(rows()[0]).not.toHaveTextContent('Attempt');
    expect(rows()[0]).toHaveAttribute('href', `/submissions/${SUB_ID}`);
    expect(rows()[1]).toHaveTextContent(/Longest Word.*Version 4.*Attempt 2.*Not processed/);
    expect(document.body).not.toHaveTextContent('int main');
  });

  it('filters by the challenge in the address and can show everything again', async () => {
    const fake = installStudentSubmissions({ records: [detail(), other] });
    const { router } = renderApp('/submissions?challenge=longest-word');
    await screen.findByRole('list', { name: 'Submissions' });
    expect(rows()).toHaveLength(1);
    expect(fake.calls.filter((c) => c.path === '/submissions').at(-1).params).toEqual({
      challenge: 'longest-word',
    });
    fireEvent.click(screen.getByRole('link', { name: 'Show all submissions' }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(router.state.location.search).toBe('');
  });

  it('ignores a filter that isn’t a challenge address', async () => {
    const fake = installStudentSubmissions();
    renderApp('/submissions?challenge=Not%20A%20Slug');
    await screen.findByRole('list', { name: 'Submissions' });
    expect(fake.calls.filter((c) => c.path === '/submissions').at(-1).params).toEqual({});
  });

  it('loads more pages', async () => {
    installStudentSubmissions({ records: [detail(), other], pageSize: 1 });
    renderApp('/submissions');
    await screen.findByRole('list', { name: 'Submissions' });
    expect(rows()).toHaveLength(1);
    click('Load more');
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it.each([
    ['/submissions', 'You haven’t submitted anything yet.', '/challenges'],
    [
      '/submissions?challenge=sum-two',
      'You haven’t submitted anything for this challenge.',
      '/challenges/sum-two',
    ],
  ])('explains an empty history at %s', async (path, text, href) => {
    installStudentSubmissions({ records: [] });
    renderApp(path);
    const message = await screen.findByText(text, { exact: false });
    expect(within(message).getByRole('link')).toHaveAttribute('href', href);
  });

  it('offers to try again after a failed load', async () => {
    let next = fail(500, 'INTERNAL');
    installStudentSubmissions({ routes: { 'GET /submissions': () => next } });
    renderApp('/submissions');
    await screen.findByText("Couldn't load your submissions");
    next = { status: 200, data: { data: [], meta: { nextCursor: null } } };
    click('Try again');
    expect(await screen.findByText(/haven’t submitted anything yet/)).toBeInTheDocument();
  });

  it('is reached from the header and the challenge page', async () => {
    installStudentSubmissions();
    renderApp('/challenges/sum-two');
    expect(await screen.findByRole('link', { name: 'Submissions' })).toHaveAttribute(
      'href',
      '/submissions',
    );
    expect(
      await screen.findByRole('link', { name: 'Your submissions for this challenge' }),
    ).toHaveAttribute('href', '/submissions?challenge=sum-two');
  });
});

describe('one submission', () => {
  const open = (id = SUB_ID) => renderApp(`/submissions/${id}`);
  const status = () => screen.findByRole('region', { name: 'Status' });

  it('shows what was sent and says honestly that nothing has been graded', async () => {
    installStudentSubmissions();
    open();
    expect(await status()).toHaveTextContent(
      /Queued.*waiting to be evaluated.*Nothing has been judged/,
    );
    expect(screen.queryByRole('region', { name: 'Result' })).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull(); // no made-up progress
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sum Two Numbers');
    expect(screen.getByLabelText('Source code').textContent).toBe('int main() {\n\treturn 0;\n}\n');
    expect(
      screen.getByRole('link', { name: 'Read the version you submitted against' }),
    ).toHaveAttribute('href', `/submissions/${SUB_ID}/challenge`);
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    expect(document.querySelector('article')).not.toHaveTextContent(/accepted|wrong answer|score/i);
  });

  const result = () => screen.findByRole('region', { name: 'Result' });

  it('follows an evaluation to its result, then stops asking', async () => {
    const fake = installStudentSubmissions();
    open();
    await status();
    fake.state.records[SUB_ID] = detail({ state: 'PROCESSING' });
    await waitFor(async () => expect(await status()).toHaveTextContent(/compiled and tested/), {
      timeout: 4000,
    });
    fake.state.records[SUB_ID] = evaluated();
    expect(await screen.findByText('3 of 5 tests passed', {}, { timeout: 5000 })).toBeVisible();
    expect(await status()).toHaveTextContent(/Wrong answer.*at least one output didn’t match/);
    const checks = fake.count(`GET /submissions/${SUB_ID}/status`);
    const loads = fake.count(`GET /submissions/${SUB_ID}`);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(fake.count(`GET /submissions/${SUB_ID}/status`)).toBe(checks);
    expect(fake.count(`GET /submissions/${SUB_ID}`)).toBe(loads);
    expect(loads).toBe(2); // opening it, and fetching the result once
  }, 20_000);

  it('shows a stored result when opened again: examples in detail, hidden tests counted', async () => {
    installStudentSubmissions({ records: [evaluated()] });
    open();
    const section = await result();
    expect(section).toHaveTextContent('3 of 5 tests passed');
    expect(section).toHaveTextContent('GNU g++ 14.2.0');
    expect(section).toHaveTextContent('12 ms');
    expect(section).toHaveTextContent('1.5 MB');
    const examples = within(screen.getByRole('list', { name: 'Example tests' })).getAllByRole(
      'listitem',
    );
    expect(examples).toHaveLength(2);
    expect(examples[0]).toHaveTextContent(/Example 1.*Accepted.*under 10 ms · 1\.0 MB/);
    expect(examples[1]).toHaveTextContent(/Example 2.*Wrong answer/);
    // The failing one is open, the passing one closed.
    expect(examples[0].querySelector('details').open).toBe(false);
    expect(examples[1].querySelector('details').open).toBe(true);
    expect(screen.getByLabelText('Output for example 2').textContent).toBe('41\n');
    expect(section).toHaveTextContent('Hidden tests: 2 of 3 passed');
    expect(section).toHaveTextContent('Their inputs and outputs aren’t shown.');
    expect(section).not.toHaveTextContent('The first failure was on a hidden test');
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });

  it('shows compiler messages as text, and no tests', async () => {
    const compileOutput = 'main.cpp:1:1: error: <script>alert(1)</script>';
    installStudentSubmissions({ records: [notCompiled(compileOutput)] });
    open();
    expect((await screen.findByLabelText('Compiler messages')).textContent).toBe(compileOutput);
    expect(await status()).toHaveTextContent(/Compilation error.*no test was run/);
    expect(await result()).toHaveTextContent('0 of 5 tests passed');
    expect(screen.queryByRole('list', { name: 'Example tests' })).toBeNull();
    expect(await result()).not.toHaveTextContent(/Hidden tests|Time|Memory/);
    expect(document.querySelector('article script')).toBeNull();
  });

  it.each([
    [{ signal: 11, exitCode: null }, /signal 11: it used memory it didn’t own/],
    [{ signal: 31, exitCode: null }, /stopped by signal 31\./],
    [{ signal: null, exitCode: 3 }, /exit code 3 instead of 0/],
  ])('says how a crash on an example ended: %j', async (runtimeError, wording) => {
    installStudentSubmissions({
      records: [
        evaluated(
          { runtimeError, firstFailure: { visibility: 'PUBLIC', verdict: 'RUNTIME_ERROR' } },
          { verdict: 'RUNTIME_ERROR' },
        ),
      ],
    });
    open();
    expect(await result()).toHaveTextContent(wording);
  });

  it('says when the first failure was hidden, with nothing about it', async () => {
    installStudentSubmissions({
      records: [
        evaluated(
          { firstFailure: { visibility: 'HIDDEN', verdict: 'TIME_LIMIT_EXCEEDED' } },
          { verdict: 'TIME_LIMIT_EXCEEDED' },
        ),
      ],
    });
    open();
    expect(await result()).toHaveTextContent('The first failure was on a hidden test.');
  });

  it('marks output that was cut short or too large', async () => {
    const publicTests = [
      {
        number: 1,
        verdict: 'WRONG_ANSWER',
        cpuTimeMs: 20,
        memoryKb: 2048,
        outputTooLarge: true,
        output: 'xxxx',
        outputTruncated: true,
      },
    ];
    installStudentSubmissions({ records: [evaluated({ publicTests })] });
    open();
    const section = await result();
    expect(section).toHaveTextContent('It printed more than the output limit.');
    expect(section).toHaveTextContent('Only the beginning is shown.');
  });

  it('offers to load a result that didn’t arrive', async () => {
    let attempts = 0;
    installStudentSubmissions({
      routes: {
        [`GET /submissions/${SUB_ID}`]: () => {
          attempts += 1;
          if (attempts === 1) return ok(detail({ state: 'PROCESSING' }));
          return attempts === 2 ? NETWORK_ERROR : ok(evaluated());
        },
        [`GET /submissions/${SUB_ID}/status`]: () => ok(statusOf(evaluated())),
      },
    });
    open();
    expect(
      await screen.findByText("Couldn't load the result", {}, { timeout: 5000 }),
    ).toBeVisible();
    expect(await status()).toHaveTextContent('Wrong answer');
    fireEvent.click(within(await result()).getByRole('button', { name: /try again|retry/i }));
    await waitFor(async () => expect(await result()).toHaveTextContent('3 of 5 tests passed'));
  }, 15_000);

  it('shows source code as text, never as markup', async () => {
    const sourceCode = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    installStudentSubmissions({ records: [detail({ sourceCode })] });
    open();
    expect((await screen.findByLabelText('Source code')).textContent).toBe(sourceCode);
    expect(document.querySelector('img, article script')).toBeNull();
  });

  it('follows the status until it is final, then offers a retry', async () => {
    const fake = installStudentSubmissions();
    open();
    await status();
    fake.state.records[SUB_ID] = failed();
    expect(
      await screen.findByRole('button', { name: 'Retry submission' }, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(await status()).toHaveTextContent(/Not processed.*doesn’t count against you/);
    // The source is still shown: status updates don't replace the details.
    expect(screen.getByLabelText('Source code').textContent).toContain('return 0');
    const checks = fake.count(`GET /submissions/${SUB_ID}/status`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(fake.count(`GET /submissions/${SUB_ID}/status`)).toBe(checks);
  }, 15_000);

  it('retries and moves to the new submission', async () => {
    const fake = installStudentSubmissions({ records: [failed()] });
    const { router } = open();
    await screen.findByRole('button', { name: 'Retry submission' });
    click('Retry submission');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/submissions/${RETRY_ID}`));
    expect(
      await screen.findByRole('link', { name: 'This is a retry of an earlier submission' }),
    ).toHaveAttribute('href', `/submissions/${SUB_ID}`);
    expect(fake.count(`POST /submissions/${SUB_ID}/retry`)).toBe(1);
  });

  it('links to a retry already made instead of offering another', async () => {
    installStudentSubmissions({ records: [failed({ retryId: RETRY_ID, canRetry: false })] });
    open();
    expect(
      await screen.findByRole('link', { name: 'You retried this: open the new submission' }),
    ).toHaveAttribute('href', `/submissions/${RETRY_ID}`);
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });

  it.each([
    [fail(429, 'RATE_LIMITED'), /too many attempts/i],
    [fail(503, 'SERVICE_UNAVAILABLE'), /temporarily unavailable/i],
  ])('keeps the page when a retry fails (%#)', async (answer, message) => {
    installStudentSubmissions({
      records: [failed()],
      routes: { [`POST /submissions/${SUB_ID}/retry`]: () => answer },
    });
    const { router } = open();
    await screen.findByRole('button', { name: 'Retry submission' });
    click('Retry submission');
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(router.state.location.pathname).toBe(`/submissions/${SUB_ID}`);
  });

  it('doesn’t offer a retry before the email is verified', async () => {
    installStudentSubmissions({
      user: { ...student, emailVerified: false },
      records: [failed()],
    });
    open();
    expect(await status()).toHaveTextContent('Verify your email address to retry it.');
    expect(screen.queryByRole('button', { name: 'Retry submission' })).toBeNull();
  });

  it('says when a check fails, without losing the page', async () => {
    installStudentSubmissions({
      routes: { [`GET /submissions/${SUB_ID}/status`]: () => NETWORK_ERROR },
    });
    open();
    expect(
      await screen.findByText("Can't check the status right now", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Source code')).toBeInTheDocument();
  });

  it('goes to sign-in, and back, if the session ends while checking', async () => {
    installStudentSubmissions({
      routes: {
        [`GET /submissions/${SUB_ID}/status`]: () =>
          fail(401, 'UNAUTHENTICATED', 'Authentication required'),
      },
    });
    const { router } = open();
    await status();
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'), { timeout: 3000 });
    expect(router.state.location.search).toBe(`?next=%2Fsubmissions%2F${SUB_ID}`);
  });

  it('says when there is no such submission', async () => {
    installStudentSubmissions({ records: [] });
    open('d'.repeat(24));
    expect(await screen.findByRole('heading', { name: 'Submission not found' })).toBeVisible();
  });

  it('offers to try again after a failed load', async () => {
    let next = fail(500, 'INTERNAL');
    installStudentSubmissions({ routes: { [`GET /submissions/${SUB_ID}`]: () => next } });
    open();
    await screen.findByText("Couldn't load the submission");
    next = ok(detail());
    click('Try again');
    expect(await status()).toBeInTheDocument();
  });
});

describe('the version submitted against', () => {
  const pinned = (over) => ({
    [`GET /submissions/${SUB_ID}/challenge`]: () =>
      ok({ ...challengePage(), status: 'PUBLISHED', isCurrent: true, ...over }),
  });
  const open = () => renderApp(`/submissions/${SUB_ID}/challenge`);

  it('shows its text, examples and limits', async () => {
    installStudentSubmissions({ routes: pinned() });
    open();
    expect(await screen.findByText('This is the current version of the challenge.')).toBeVisible();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sum Two Numbers');
    expect(screen.getByRole('region', { name: 'Examples' })).toBeInTheDocument();
    expect(screen.getByText('1500 ms per test')).toBeInTheDocument();
    expect(screen.getByText('Stack up to 128 MB')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('says when a newer version replaced it, and links to that one', async () => {
    installStudentSubmissions({ routes: pinned({ isCurrent: false }) });
    open();
    expect(await screen.findByText('A newer version has been published')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open the current version' })).toHaveAttribute(
      'href',
      '/challenges/sum-two',
    );
  });

  it('says when the challenge was archived, with no link to it', async () => {
    installStudentSubmissions({ routes: pinned({ isCurrent: false, status: 'ARCHIVED' }) });
    open();
    expect(await screen.findByText('This challenge has been archived')).toBeVisible();
    expect(screen.queryByRole('link', { name: /current version/ })).toBeNull();
  });

  it('says when there is nothing to show', async () => {
    installStudentSubmissions({
      routes: { [`GET /submissions/${SUB_ID}/challenge`]: () => fail(404, 'NOT_FOUND') },
    });
    open();
    expect(await screen.findByRole('heading', { name: 'Submission not found' })).toBeVisible();
  });
});
