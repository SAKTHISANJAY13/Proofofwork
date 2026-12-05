import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { NETWORK_ERROR, fail, noContent, ok, setCsrfCookie } from '../../test/fakeBackend.js';
import { installOrganizationBackend, makeOrg } from '../../test/organizationBackend.js';
import { CPP, DP, GIT } from '../../test/studentBackend.js';

afterEach(() => vi.restoreAllMocks());

const id = (letter) => letter.repeat(24);
const [A, B, C, D, E] = ['a', 'b', 'c', 'd', 'e'].map(id);
const entry = (studentId, fullName, over = {}) => ({
  studentId,
  available: true,
  savedAt: '2026-12-01T10:00:00Z',
  savedBy: 'Rex Recruiter',
  noteCount: 0,
  fullName,
  headline: null,
  institution: null,
  graduationYear: null,
  skills: [{ name: DP.name, slug: DP.slug, status: 'DEMONSTRATED' }],
  ...over,
});
const list = (items) => ({ status: 200, data: { data: items, meta: { nextCursor: null } } });
const skill = (s, status, over = {}) => ({
  name: s.name,
  slug: s.slug,
  category: s.category,
  claimed: status === 'CLAIMED',
  status,
  available: 4,
  requirements: [],
  evidence:
    status === 'CLAIMED'
      ? null
      : {
          assessed: 4,
          passed: 3,
          passedByDifficulty: { EASY: 2, MEDIUM: 1, HARD: 0 },
          lastAssessedAt: '2026-11-01T10:00:00Z',
          stale: false,
        },
  ...over,
});
const candidate = (studentId, fullName, skills, over = {}) => ({
  studentId,
  fullName,
  headline: null,
  bio: null,
  location: null,
  education: null,
  links: { github: null, linkedin: null, portfolio: null },
  disclaimer: 'Not proctored.',
  saved: true,
  skills,
  ...over,
});
const note = (over = {}) => ({
  id: 'n1',
  body: 'Strong fundamentals',
  author: 'Grace Hopper',
  mine: true,
  createdAt: '2026-12-01T10:00:00Z',
  editedAt: null,
  revision: 1,
  ...over,
});

const SAVED = '/organizations/o1/saved-candidates';
const NOTES = `/organizations/o1/candidates/${A}/notes`;
const open = (path, routes, options = {}) => {
  setCsrfCookie();
  const fake = installOrganizationBackend({ ...options, routes });
  return { fake, ...renderApp(path) };
};

describe('/employer/shortlist', () => {
  it('lists saved candidates, and shows nothing of an unavailable one', async () => {
    open('/employer/shortlist', {
      [`GET ${SAVED}`]: () =>
        list([
          entry(A, 'Ada'),
          { studentId: B, available: false, savedAt: '2026-12-01T10:00:00Z' },
        ]),
    });
    const items = await screen.findByRole('list', { name: 'Shortlisted candidates' });
    expect(items).toHaveTextContent('Ada');
    expect(items).toHaveTextContent('Demonstrated');
    expect(items).toHaveTextContent('by Rex Recruiter');
    expect(items).toHaveTextContent('No longer available');
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Shortlist' })).toBeInTheDocument();
  });

  it('has empty and failure states', async () => {
    let down = true;
    open('/employer/shortlist', {
      [`GET ${SAVED}`]: () => (down ? NETWORK_ERROR : list([])),
    });
    expect(await screen.findByText("Couldn't load the shortlist")).toBeInTheDocument();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Nobody is on the shortlist yet/)).toBeInTheDocument();
  });

  it('removes only after confirmation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { fake } = open('/employer/shortlist', {
      [`GET ${SAVED}`]: () => list([entry(A, 'Ada')]),
      [`DELETE ${SAVED}/${A}`]: () => noContent(),
    });
    const remove = await screen.findByRole('button', { name: 'Remove Ada from the shortlist' });
    fireEvent.click(remove);
    expect(confirm.mock.calls[0][0]).toContain('Notes are kept');
    expect(fake.count(`DELETE ${SAVED}/${A}`)).toBe(0);
    confirm.mockReturnValue(true);
    fireEvent.click(remove);
    expect(await screen.findByText(/Nobody is on the shortlist yet/)).toBeInTheDocument();
  });

  it('allows two to four candidates to be compared, kept in the address', async () => {
    const { router } = open('/employer/shortlist', {
      [`GET ${SAVED}`]: () =>
        list([A, B, C, D, E].map((studentId, i) => entry(studentId, `Person ${i + 1}`))),
    });
    const boxes = await screen.findAllByRole('checkbox');
    fireEvent.click(boxes[0]);
    expect(screen.queryByRole('link', { name: 'Compare candidates' })).not.toBeInTheDocument();
    for (const box of boxes.slice(1, 4)) fireEvent.click(box);
    expect(screen.getByText('4 of 4 chosen to compare')).toBeInTheDocument();
    expect(boxes[4]).toBeDisabled();
    expect(router.state.location.search).toBe(`?c=${A}&c=${B}&c=${C}&c=${D}`);
    expect(screen.getByRole('link', { name: 'Compare candidates' })).toHaveAttribute(
      'href',
      `/employer/shortlist/compare?c=${A}&c=${B}&c=${C}&c=${D}`,
    );
  });

  it('adds, edits and deletes private notes', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { fake } = open('/employer/shortlist', {
      [`GET ${SAVED}`]: () => list([entry(A, 'Ada')]),
      [`GET ${NOTES}`]: () => ok([]),
      [`POST ${NOTES}`]: ({ body }) => ok(note({ body: body.body }), 201),
      [`PATCH ${NOTES}/n1`]: ({ body }) => ok(note({ body: body.body, revision: 2 })),
      [`DELETE ${NOTES}/n1`]: () => noContent(),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Private notes about Ada (0)' }));
    expect(await screen.findByText('No notes yet.')).toBeInTheDocument();
    expect(screen.getByText(/Private to your organization/)).toBeInTheDocument();
    const add = screen.getByRole('button', { name: 'Add note' });
    expect(add).toBeDisabled();

    fireEvent.change(screen.getByLabelText('New note about Ada'), {
      target: { value: 'Strong fundamentals' },
    });
    fireEvent.click(add);
    const notes = await screen.findByRole('list', { name: 'Notes about Ada' });
    expect(notes).toHaveTextContent('Strong fundamentals');
    expect(screen.getByRole('button', { name: 'Private notes about Ada (1)' })).toBeInTheDocument();

    fireEvent.click(within(notes).getByRole('button', { name: 'Edit note by Grace Hopper' }));
    fireEvent.change(screen.getByLabelText('Edit note'), { target: { value: 'Interview' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByLabelText('Edit note')).not.toBeInTheDocument());
    expect(fake.calls.find((c) => c.method === 'PATCH').body).toEqual({
      body: 'Interview',
      revision: 1,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete note by Grace Hopper' }));
    expect(await screen.findByText('No notes yet.')).toBeInTheDocument();
  });

  it('keeps the draft and shows the newer text when an edit is out of date', async () => {
    let current = note();
    open('/employer/shortlist', {
      [`GET ${SAVED}`]: () => list([entry(A, 'Ada', { noteCount: 1 })]),
      [`GET ${NOTES}`]: () => ok([current]),
      [`PATCH ${NOTES}/n1`]: () => {
        current = note({ body: 'Changed in another tab', revision: 2 });
        return fail(409, 'STALE_REVISION', 'This note changed since you opened it.');
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Private notes about Ada (1)' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit note by Grace Hopper' }));
    fireEvent.change(screen.getByLabelText('Edit note'), { target: { value: 'My draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Changed in another tab')).toBeInTheDocument();
    expect(screen.getByText('This note changed since you opened it.')).toBeInTheDocument();
    expect(screen.getByLabelText('Edit note')).toHaveValue('My draft');
  });

  it('lets a recruiter delete only their own notes', async () => {
    open(
      '/employer/shortlist',
      {
        [`GET ${SAVED}`]: () => list([entry(A, 'Ada', { noteCount: 1 })]),
        [`GET ${NOTES}`]: () => ok([note({ mine: false, author: null })]),
      },
      { role: 'RECRUITER' },
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Private notes about Ada (1)' }));
    expect(await screen.findByText(/Former member/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete note/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit note/ })).not.toBeInTheDocument();
  });

  it('is not offered to an organization awaiting approval', async () => {
    open(
      '/employer/shortlist',
      { [`GET ${SAVED}`]: () => fail(403, 'ORG_NOT_ACTIVE') },
      { organization: makeOrg({ status: 'PENDING' }) },
    );
    expect(await screen.findByText(/approved organizations only/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Shortlist' })).not.toBeInTheDocument();
  });
});

describe('/employer/shortlist/compare', () => {
  const path = (...ids) => `/employer/shortlist/compare?${ids.map((i) => `c=${i}`).join('&')}`;

  it('aligns skills, and keeps claims and missing evidence apart', async () => {
    open(path(A, B), {
      [`GET /candidates/${A}`]: () =>
        ok(candidate(A, 'Ada', [skill(DP, 'DEMONSTRATED'), skill(GIT, 'CLAIMED')])),
      [`GET /candidates/${B}`]: () => ok(candidate(B, 'Bob', [skill(CPP, 'ASSESSED')])),
    });
    const table = await screen.findByRole('table');
    // The first row names the candidates; later column-group headers are categories.
    const [head] = within(table).getAllByRole('row');
    expect([...head.children].map((h) => h.textContent)).toEqual(['Skill', 'Ada', 'Bob']);
    const row = (name) =>
      within(table).getByRole('rowheader', { name }).closest('tr').querySelectorAll('td');
    const [adaDp, bobDp] = row(DP.name);
    expect(adaDp).toHaveTextContent('Demonstrated');
    expect(adaDp).toHaveTextContent('3 of 4 passed');
    expect(bobDp).toHaveTextContent(/^No evidence$/);
    expect(row(GIT.name)[0]).toHaveTextContent('Claimed, not verified');
    expect(screen.getByText('Not proctored.')).toBeInTheDocument();
    expect(screen.queryByText(/score/i, { selector: 'td' })).not.toBeInTheDocument();
  });

  it('says why a column is empty, and lets it be removed', async () => {
    const { router } = open(path(A, B, C), {
      [`GET /candidates/${A}`]: () => ok(candidate(A, 'Ada', [skill(DP, 'DEMONSTRATED')])),
      [`GET /candidates/${B}`]: () => fail(404, 'NOT_FOUND'),
      [`GET /candidates/${C}`]: () => ok(candidate(C, 'Cat', [], { saved: false })),
    });
    const table = await screen.findByRole('table');
    expect(table).toHaveTextContent('No longer available');
    expect(table).toHaveTextContent('Not on your shortlist');
    expect(table).not.toHaveTextContent('Cat');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Candidate 2 from the comparison' }));
    expect(router.state.location.search).toBe(`?c=${A}&c=${C}`);
  });

  it('asks for at least two', async () => {
    const { fake } = open(path(A), {});
    expect(await screen.findByText(/Choose at least 2 candidates/)).toBeInTheDocument();
    expect(fake.count(`GET /candidates/${A}`)).toBe(0);
  });
});

describe('unsaved notes (F6, F7)', () => {
  const NOT_FOUND = () => fail(404, 'NOT_FOUND', 'Not found.');
  const first = note();
  const second = note({ id: 'n2', body: 'Second note' });

  async function openNotes(routes = {}, saved = [first, second]) {
    open('/employer/shortlist', {
      [`GET ${SAVED}`]: () => list([entry(A, 'Ada', { noteCount: saved.length })]),
      [`GET ${NOTES}`]: () => ok(saved),
      ...routes,
    });
    fireEvent.click(await screen.findByRole('button', { name: /Private notes about Ada/ }));
    await screen.findByRole('list', { name: 'Notes about Ada' });
  }
  const type = (label, value) =>
    fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } });
  const newNote = () => type('New note about Ada', 'half written');
  const editButtons = () => screen.getAllByRole('button', { name: /^Edit note by/ });
  const deleteButtons = () => screen.getAllByRole('button', { name: /^Delete note by/ });

  it('says a draft will be discarded before removal, and keeps it if refused', async () => {
    await openNotes();
    newNote();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ada from the shortlist' }));
    expect(confirm.mock.calls[0][0]).toContain('Your unsaved note will be discarded');
    expect(screen.getByRole('textbox', { name: 'New note about Ada' })).toHaveValue('half written');
  });

  it('keeps a draft, hides saved notes and sends nothing when the candidate goes', async () => {
    let gone = false;
    const adds = [];
    await openNotes({
      [`GET ${NOTES}`]: () => (gone ? NOT_FOUND() : ok([first])),
      [`POST ${NOTES}`]: (call) => {
        adds.push(call);
        gone = true;
        return NOT_FOUND();
      },
    });
    newNote();
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));

    expect(await screen.findByText('These notes can’t be opened now')).toBeInTheDocument();
    expect(screen.getByText(/has not been saved/)).toBeInTheDocument();
    expect(screen.queryByText(first.body)).toBeNull();
    const kept = screen.getByRole('textbox', { name: 'Unsaved new note' });
    expect(kept).toHaveValue('half written');
    expect(kept).toHaveAttribute('readonly');
    expect(adds).toHaveLength(1);

    gone = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('textbox', { name: 'New note about Ada' })).toHaveValue(
      'half written',
    );
    expect(adds).toHaveLength(1);
  });

  it('asks before another note replaces unsaved changes', async () => {
    await openNotes();
    fireEvent.click(editButtons()[0]);
    type('Edit note', 'changed');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    fireEvent.click(editButtons()[0]); // the other note's: the edited one has none now
    expect(screen.getByRole('textbox', { name: 'Edit note' })).toHaveValue('changed');
    confirm.mockReturnValueOnce(true);
    fireEvent.click(editButtons()[0]);
    expect(screen.getByRole('textbox', { name: 'Edit note' })).toHaveValue('Second note');
  });

  it('closes the editor, with nothing left unsaved, when its note is deleted', async () => {
    let finish;
    await openNotes(
      { [`DELETE ${NOTES}/n1`]: () => new Promise((resolve) => (finish = resolve)) },
      [first],
    );
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    // One write at a time: nothing else can start on the note while it is deleted.
    fireEvent.click(deleteButtons()[0]);
    expect(editButtons()[0]).toBeDisabled();
    expect(deleteButtons()[0]).toBeDisabled();
    await waitFor(() => expect(finish).toBeDefined());
    finish(noContent());

    expect(await screen.findByText('No notes yet.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Edit note' })).toBeNull();
    expect(screen.queryByText('The note you were editing was deleted')).toBeNull();
    // The page's guard hears of it one render later.
    await waitFor(() => {
      const unload = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(false);
    });
  });

  it('keeps the edit when someone else deleted the note, and does not offer to save it', async () => {
    let saved = [first, second];
    await openNotes({
      [`GET ${NOTES}`]: () => ok(saved),
      [`PATCH ${NOTES}/n1`]: () => {
        saved = [second];
        return NOT_FOUND();
      },
    });
    fireEvent.click(editButtons()[0]);
    type('Edit note', 'changed');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('The note you were editing was deleted')).toBeInTheDocument();
    expect(
      screen.getByRole('textbox', { name: 'Unsaved changes to the deleted note' }),
    ).toHaveValue('changed');
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Discard these changes' }));
    expect(screen.queryByText('The note you were editing was deleted')).toBeNull();
  });

  it('keeps the note and the edit when saving or deleting fails', async () => {
    const broken = () => fail(500, 'INTERNAL', 'An unexpected error occurred');
    await openNotes({ [`PATCH ${NOTES}/n1`]: broken, [`DELETE ${NOTES}/n2`]: broken });
    fireEvent.click(editButtons()[0]);
    type('Edit note', 'changed');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(deleteButtons()[0]);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(second.body)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Edit note' })).toHaveValue('changed');
  });

  it('never shows an empty or old list while trying an unavailable candidate again', async () => {
    let mode = 'ok';
    await openNotes({
      [`GET ${NOTES}`]: () => {
        if (mode === 'gone') return NOT_FOUND();
        if (mode === 'broken') return fail(500, 'INTERNAL', 'An unexpected error occurred');
        return ok([first]);
      },
      [`POST ${NOTES}`]: () => {
        mode = 'gone';
        return NOT_FOUND();
      },
    });
    newNote();
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await screen.findByText('These notes can’t be opened now');

    for (const next of ['gone', 'broken']) {
      mode = next;
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(screen.queryByText('No notes yet.')).toBeNull();
      expect(screen.queryByText(first.body)).toBeNull();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
      expect(screen.queryByText('No notes yet.')).toBeNull();
      expect(screen.getByRole('textbox', { name: 'Unsaved new note' })).toHaveValue('half written');
    }
    expect(screen.getByRole('alert')).toHaveTextContent(/wrong on our side/);

    mode = 'ok';
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(first.body)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'New note about Ada' })).toHaveValue('half written');
  });

  it('keeps keyboard focus in the panel when the pressed button goes away', async () => {
    await openNotes({ [`DELETE ${NOTES}/n2`]: () => noContent() });
    fireEvent.click(editButtons()[0]);
    expect(screen.getByRole('textbox', { name: 'Edit note' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(editButtons()[0]).toHaveFocus();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(deleteButtons()[1]);
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'New note about Ada' })).toHaveFocus(),
    );
  });
});

describe('notes when access is refused (F6)', () => {
  const first = note();
  const NEW_A = 'New note about Ada';
  const notesOf = (letter) => `/organizations/o1/candidates/${letter}/notes`;
  const type = (label, value) =>
    fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } });
  const press = (name) => fireEvent.click(screen.getByRole('button', { name }));
  const held = () => {
    let finish;
    const promise = new Promise((resolve) => (finish = resolve));
    return { handler: () => promise, finish: (value) => finish(value) };
  };

  async function openPanels(routes, people = [[A, 'Ada']]) {
    const app = open('/employer/shortlist', {
      [`GET ${SAVED}`]: () => list(people.map(([i, n]) => entry(i, n, { noteCount: 1 }))),
      ...routes,
    });
    for (const [, name] of people) {
      const toggle = new RegExp(`Private notes about ${name}`);
      fireEvent.click(await screen.findByRole('button', { name: toggle }));
      await screen.findByRole('list', { name: `Notes about ${name}` });
    }
    return app;
  }

  it.each([
    [403, 'ORG_NOT_ACTIVE'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
  ])('%i %s drops saved notes, and keeps drafts read only and unsent', async (status, code) => {
    let refusing = false;
    const refusal = () => fail(status, code, 'Refused.');
    const sent = [];
    await openPanels({
      [`GET ${NOTES}`]: () => (refusing ? refusal() : ok([first])),
      [`PATCH ${NOTES}/n1`]: (call) => {
        sent.push(call);
        refusing = true;
        return refusal();
      },
    });
    type(NEW_A, 'half written');
    press(/^Edit note by/);
    type('Edit note', 'rewritten');
    press('Save changes');

    expect(await screen.findByText('These notes can’t be opened now')).toBeInTheDocument();
    expect(screen.queryByText(first.body)).toBeNull();
    for (const [label, value] of [
      ['Unsaved new note', 'half written'],
      ['Unsaved changes to a note', 'rewritten'],
    ]) {
      const box = await screen.findByRole('textbox', { name: label });
      expect(box).toHaveValue(value);
      expect(box).toHaveAttribute('readonly');
    }
    refusing = false;
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
    press('Try again');
    expect(await screen.findByText(first.body)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: NEW_A })).toHaveValue('half written');
    expect(screen.getByRole('textbox', { name: 'Edit note' })).toHaveValue('rewritten');
    expect(sent).toHaveLength(1);
  });

  it('holds no copy of a saved note in an editor that had no changes', async () => {
    await openPanels({
      [`GET ${NOTES}`]: () => ok([first]),
      [`POST ${NOTES}`]: () => fail(403, 'ORG_NOT_ACTIVE', 'Refused.'),
    });
    press(/^Edit note by/);
    type(NEW_A, 'half written');
    press('Add note');
    await screen.findByText('These notes can’t be opened now');
    expect(screen.queryByDisplayValue(first.body)).toBeNull();
    expect(screen.queryByText(first.body)).toBeNull();
  });

  // The session boundary, by decision: nothing private outlives the session.
  it('on 401 goes to sign-in and keeps no note text, saved or typed', async () => {
    let posts = 0;
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { router } = await openPanels({
      [`GET ${NOTES}`]: () => ok([first]),
      [`POST ${NOTES}`]: () => {
        posts += 1;
        return fail(401, 'UNAUTHENTICATED', 'Sign in.');
      },
    });
    type(NEW_A, 'half written');
    press('Add note');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(screen.queryByText(first.body)).toBeNull();
    expect(screen.queryByDisplayValue('half written')).toBeNull();
    const stored = JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
    expect(stored).not.toContain('half written');
    expect(stored).not.toContain(first.body);
    expect(confirm).not.toHaveBeenCalled();
    expect(posts).toBe(1);
  });

  it('clears every open panel on 403, and ignores a success that arrives later', async () => {
    const late = held();
    await openPanels(
      {
        [`GET ${NOTES}`]: () => ok([first]),
        [`GET ${notesOf(B)}`]: () => ok([note({ id: 'n9', body: 'About Boole' })]),
        [`POST ${NOTES}`]: late.handler,
        [`POST ${notesOf(B)}`]: () => fail(403, 'ORG_NOT_ACTIVE', 'Refused.'),
      },
      [
        [A, 'Ada'],
        [B, 'Boole'],
      ],
    );
    type(NEW_A, 'half written');
    fireEvent.click(screen.getAllByRole('button', { name: 'Add note' })[0]);
    type('New note about Boole', 'other');
    fireEvent.click(screen.getAllByRole('button', { name: 'Add note' })[1]);

    await waitFor(() =>
      expect(screen.getAllByText('These notes can’t be opened now')).toHaveLength(2),
    );
    late.finish(ok(note({ id: 'n3', body: 'Arrived late' }), 201));
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(2),
    );
    expect(screen.queryByText(first.body)).toBeNull();
    expect(screen.queryByText('Arrived late')).toBeNull();
    expect(screen.queryByText('About Boole')).toBeNull();
  });

  it('doesn’t treat a lost connection as lost access', async () => {
    await openPanels({
      [`GET ${NOTES}`]: () => ok([first]),
      [`POST ${NOTES}`]: () => NETWORK_ERROR,
    });
    type(NEW_A, 'half written');
    press('Add note');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Check your connection/);
    expect(screen.getByText(first.body)).toBeInTheDocument();
    expect(screen.queryByText('These notes can’t be opened now')).toBeNull();
    expect(screen.getByRole('textbox', { name: NEW_A })).toHaveValue('half written');
  });

  it('sends once, and keeps the text from changing while it is being sent', async () => {
    const slow = held();
    let sent = 0;
    await openPanels({
      [`GET ${NOTES}`]: () => ok([first]),
      [`PATCH ${NOTES}/n1`]: () => {
        sent += 1;
        return slow.handler();
      },
    });
    press(/^Edit note by/);
    type('Edit note', 'rewritten');
    const form = screen.getByRole('button', { name: 'Save changes' }).closest('form');
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(screen.getByRole('textbox', { name: 'Edit note' })).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    slow.finish(ok(note({ body: 'rewritten', revision: 2 })));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Edit note' })).toBeNull());
    expect(screen.getByText('rewritten')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Edit note by/ })).toHaveFocus();
    expect(sent).toBe(1);
  });
});
