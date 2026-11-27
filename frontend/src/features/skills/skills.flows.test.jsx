import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { NETWORK_ERROR, fail, noContent, ok } from '../../test/fakeBackend.js';
import { CPP, DP, GIT, claimOf, installStudentBackend, skill } from '../../test/studentBackend.js';

afterEach(() => vi.restoreAllMocks());

const searches = (fake) => fake.calls.filter((c) => c.method === 'GET' && c.path === '/skills');
const claimsSent = (fake) =>
  fake.calls.filter((c) => c.method === 'POST' && c.path === '/students/me/skills');
const combobox = () => screen.getByRole('combobox', { name: 'Search skills' });
const results = () => within(screen.getByRole('listbox'));
const option = (name) =>
  results().getByRole('option', { name: new RegExp(name.replace(/[+]/g, '\\+')) });
const claimedList = () =>
  screen.getByRole('heading', { name: 'Your claimed skills' }).parentElement;

async function open(options) {
  const fake = installStudentBackend(options);
  const utils = renderApp('/student/profile');
  await screen.findByRole('combobox', { name: 'Search skills' });
  return { fake, ...utils };
}
const ready = () =>
  waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-busy', 'false'));

describe('searching skills', () => {
  it('browses skills with category and type information', async () => {
    await open();
    await ready();
    expect(option('C++')).toHaveTextContent('Languages · Programming language');
    expect(option('Git')).toHaveTextContent('Tools · Not yet assessable');
  });

  it('debounces typing into a single request', async () => {
    const { fake } = await open();
    await ready();
    const before = searches(fake).length;
    for (const q of ['d', 'dy', 'dyn']) fireEvent.change(combobox(), { target: { value: q } });
    await waitFor(() => expect(searches(fake).length).toBe(before + 1), { timeout: 2000 });
    await ready();
    expect(searches(fake).at(-1).params).toEqual({ limit: 50, q: 'dyn' });
    expect(results().getAllByRole('option')).toHaveLength(1);
  });

  it('reuses results for a search it already made', async () => {
    const { fake } = await open();
    await ready();
    const search = async (value) => {
      fireEvent.change(combobox(), { target: { value } });
      await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-busy', 'true'));
      await ready();
    };
    await search('git');
    const count = searches(fake).length;
    await search('');
    await search('git');
    expect(searches(fake).length).toBe(count);
  });

  it('filters by category and type', async () => {
    const { fake } = await open();
    await ready();
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Languages' } });
    await waitFor(() =>
      expect(searches(fake).at(-1).params).toEqual({ limit: 50, category: 'Languages' }),
    );
    await ready();
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'TOPIC' } });
    await waitFor(() =>
      expect(searches(fake).at(-1).params).toMatchObject({ category: 'Languages', kind: 'TOPIC' }),
    );
    expect(await screen.findByText('No skills match your search.')).toBeInTheDocument();
  });

  it('shows a search failure with retry', async () => {
    let down = true;
    await open({ routes: { 'GET /skills': () => (down ? NETWORK_ERROR : ok([GIT])) } });
    expect(await screen.findByText("Couldn't search skills")).toBeInTheDocument();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('option', { name: /Git/ })).toBeInTheDocument();
  });

  it('never shows results for an older query as selectable', async () => {
    let release;
    const { fake } = await open({
      routes: {
        'GET /skills': async (call) => {
          if (call.params.q === 'slow') await new Promise((r) => (release = r));
          return ok(call.params.q === 'slow' ? [GIT] : [CPP]);
        },
      },
    });
    await ready();
    fireEvent.change(combobox(), { target: { value: 'slow' } });
    await waitFor(() => expect(release).toBeTypeOf('function'));
    fireEvent.keyDown(combobox(), { key: 'ArrowDown' });
    fireEvent.keyDown(combobox(), { key: 'Enter' });
    expect(claimsSent(fake)).toHaveLength(0);
    release();
  });
});

describe('claiming skills', () => {
  it('claims with the mouse, sends only the id, and updates list and completion', async () => {
    const { fake } = await open();
    await ready();
    const profileReads = fake.count('GET /students/me/profile');
    fireEvent.click(option('C++'));
    expect(await within(claimedList()).findByText('C++')).toBeInTheDocument();
    expect(claimsSent(fake)[0].body).toEqual({ skillId: CPP.id });
    expect(within(claimedList()).getByText('Claimed')).toBeInTheDocument();
    expect(option('C++')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('1 / 30 claimed')).toBeInTheDocument();
    await waitFor(() =>
      expect(fake.count('GET /students/me/profile')).toBeGreaterThan(profileReads),
    );
  });

  it('works from the keyboard: arrows, Enter, Escape', async () => {
    const { fake } = await open();
    await ready();
    fireEvent.keyDown(combobox(), { key: 'ArrowDown' });
    fireEvent.keyDown(combobox(), { key: 'ArrowDown' });
    expect(combobox().getAttribute('aria-activedescendant')).toBe(option('Dynamic').id);
    expect(option('Dynamic')).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(combobox(), { key: 'Enter' });
    expect(await within(claimedList()).findByText('Dynamic Programming')).toBeInTheDocument();
    fireEvent.keyDown(combobox(), { key: 'ArrowUp' });
    expect(combobox().getAttribute('aria-activedescendant')).toBe(option('C++').id);
    fireEvent.change(combobox(), { target: { value: 'git' } });
    fireEvent.keyDown(combobox(), { key: 'Escape' });
    expect(combobox()).toHaveValue('');
    expect(claimsSent(fake)).toHaveLength(1);
  });

  it('keeps a single highlighted option when pointer and keyboard are mixed', async () => {
    await open();
    await ready();
    fireEvent.keyDown(combobox(), { key: 'ArrowDown' });
    fireEvent.mouseEnter(option('Git'));
    const selected = () => results().queryAllByRole('option', { selected: true });
    expect(selected()).toEqual([option('Git')]);
    fireEvent.keyDown(combobox(), { key: 'ArrowUp' });
    expect(selected()).toEqual([option('Dynamic')]);
  });

  it('does not send a second claim for a claimed or pending skill', async () => {
    let release;
    const { fake } = await open({
      claims: [claimOf(GIT)],
      routes: {
        'POST /students/me/skills': async () => {
          await new Promise((r) => (release = r));
          return ok(claimOf(CPP), 201);
        },
      },
    });
    await ready();
    fireEvent.click(option('Git'));
    fireEvent.click(option('C++'));
    fireEvent.click(option('C++'));
    expect(await screen.findByText('Adding…')).toBeInTheDocument();
    expect(claimsSent(fake)).toHaveLength(1);
    release();
  });

  it('explains ALREADY_CLAIMED and reloads the list', async () => {
    const { fake } = await open({
      routes: { 'POST /students/me/skills': () => fail(409, 'ALREADY_CLAIMED') },
    });
    await ready();
    const reads = fake.count('GET /students/me/skills');
    fireEvent.click(option('C++'));
    expect(await screen.findByText('You already claim C++.')).toBeInTheDocument();
    await waitFor(() => expect(fake.count('GET /students/me/skills')).toBeGreaterThan(reads));
  });

  it('shows the server message for CLAIM_LIMIT', async () => {
    await open({
      routes: {
        'POST /students/me/skills': () =>
          fail(409, 'CLAIM_LIMIT', 'You can claim up to 30 skills. Remove one to add another.'),
      },
    });
    await ready();
    fireEvent.click(option('C++'));
    expect(await screen.findByText(/You can claim up to 30 skills/)).toBeInTheDocument();
  });

  it('disables adding at 30 claims', async () => {
    const many = Array.from({ length: 30 }, (_, i) => skill(`x${i}`, `Extra ${i}`));
    const { fake } = await open({ claims: many.map(claimOf), skills: [CPP, ...many] });
    await ready();
    expect(screen.getByText('30 / 30 claimed')).toBeInTheDocument();
    expect(screen.getByText(/reached the maximum/)).toBeInTheDocument();
    expect(option('C++')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(option('C++'));
    expect(claimsSent(fake)).toHaveLength(0);
  });

  it('on SKILL_INACTIVE says so and searches again', async () => {
    const { fake } = await open({
      routes: { 'POST /students/me/skills': () => fail(409, 'SKILL_INACTIVE') },
    });
    await ready();
    const count = searches(fake).length;
    fireEvent.click(option('C++'));
    expect(await screen.findByText('C++ is no longer available to claim.')).toBeInTheDocument();
    await waitFor(() => expect(searches(fake).length).toBeGreaterThan(count));
  });
});

describe('claimed skills', () => {
  it('are grouped, marked self-reported, with retired and not-yet-assessable labels and no status control', async () => {
    const old = skill('s-old', 'COBOL', { category: 'Languages', active: false });
    await open({ claims: [claimOf(old), claimOf(GIT), claimOf(DP)] });
    const list = claimedList();
    expect(within(list).getByText("Retired: can't be re-added")).toBeInTheDocument();
    expect(within(list).getByText('Not yet assessable')).toBeInTheDocument();
    expect(within(list).getAllByText('Claimed')).toHaveLength(3);
    expect(list).not.toHaveTextContent(/demonstrated|assessed|expert/i);
    expect(within(list).queryByRole('combobox')).toBeNull();
    expect(screen.getByText(/self-reported\. ProofWork hasn't verified them/)).toBeInTheDocument();
  });

  it('removes a claim', async () => {
    const { fake } = await open({ claims: [claimOf(GIT)] });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Git' }));
    expect(await screen.findByText(/haven't claimed any skills yet/)).toBeInTheDocument();
    expect(fake.count('DELETE /students/me/skills/s-git')).toBe(1);
  });

  it('asks before removing a retired skill (it cannot be added again)', async () => {
    const old = skill('s-old', 'COBOL', { active: false });
    const { fake } = await open({ claims: [claimOf(old)] });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove COBOL' }));
    expect(confirm).toHaveBeenCalled();
    expect(fake.count('DELETE /students/me/skills/s-old')).toBe(0);
  });

  it('treats NOT_CLAIMED as already removed and reloads', async () => {
    let gone = false;
    await open({
      routes: {
        'GET /students/me/skills': () => ok(gone ? [] : [claimOf(GIT)]),
        'DELETE /students/me/skills/s-git': () => {
          gone = true;
          return fail(404, 'NOT_CLAIMED');
        },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Git' }));
    expect(await screen.findByText(/haven't claimed any skills yet/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a removal failure and keeps the claim', async () => {
    await open({
      claims: [claimOf(GIT)],
      routes: { 'DELETE /students/me/skills/s-git': () => NETWORK_ERROR },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Git' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/can't reach/i);
    expect(screen.getByRole('button', { name: 'Remove Git' })).toBeInTheDocument();
  });

  it('shows a loading error with retry', async () => {
    let down = true;
    installStudentBackend({
      routes: { 'GET /students/me/skills': () => (down ? NETWORK_ERROR : ok([claimOf(GIT)])) },
    });
    renderApp('/student/profile');
    expect(await screen.findByText("Couldn't load your skills")).toBeInTheDocument();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Remove Git' })).toBeInTheDocument();
  });

  it('removing works even if the server answers 204 with no body', async () => {
    await open({
      claims: [claimOf(GIT)],
      routes: { 'DELETE /students/me/skills/s-git': () => noContent() },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Git' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove Git' })).toBeNull());
  });
});
