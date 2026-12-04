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
