import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCookies, employer, fail, noContent, ok } from '../../test/fakeBackend.js';
import { renderApp } from '../../test/renderApp.jsx';
import { installStudentBackend, NOT_PENDING } from '../../test/studentBackend.js';

beforeEach(() => {
  clearCookies();
  vi.restoreAllMocks();
});

const skill = (name, group, over = {}) => ({
  slug: name.toLowerCase(),
  name,
  group,
  status: null,
  claimed: false,
  active: true,
  assessed: 0,
  passed: 0,
  available: 5,
  demonstratedReachable: true,
  ...over,
});

const suggestion = (title, over = {}) => ({
  slug: title.toLowerCase().replaceAll(' ', '-'),
  title,
  version: 1,
  difficulty: 'MEDIUM',
  skills: [{ slug: 'sorting', name: 'Sorting' }],
  previouslyAttempted: false,
  reason: `Reason for ${title}`,
  evidence: 'Sorting: 1 of 2 assessed challenges passed.',
  ...over,
});

const READY = {
  state: 'CONSENT_REQUIRED',
  consented: false,
  provider: 'Anthropic',
  consentVersion: '2026-12',
  blocked: null,
};

const ANALYSIS = {
  generatedAt: '2026-12-01T10:00:00Z',
  analysis: {
    summary: 'You are building up sorting.',
    skillNotes: [{ slug: 'sorting', name: 'Sorting', note: 'One more to go.' }],
    recommendations: [suggestion('Merge Intervals', { reason: '<b>AI reason</b>' })],
  },
};

const overview = (over = {}) => ({
  calculation: NOT_PENDING,
  skills: [
    skill('Sorting', 'PARTIAL', { status: 'PARTIALLY_DEMONSTRATED', assessed: 2, passed: 1 }),
    skill('Strings', 'NOT_ASSESSED', { available: 1, demonstratedReachable: false }),
  ],
  recommendations: [suggestion('Merge Intervals')],
  ai: READY,
  ...over,
});

const done = (state = 'CURRENT') =>
  overview({ ai: { ...READY, ...ANALYSIS, state, consented: true } });

async function open(data = overview(), routes = {}) {
  const fake = installStudentBackend({
    routes: { 'GET /insights/me': () => ok(data), ...routes },
  });
  const view = renderApp('/student/insights');
  await screen.findByRole('heading', { name: 'Where you stand' });
  return { ...fake, ...view };
}
const ai = () => within(screen.getByRole('region', { name: 'AI explanation' }));
const button = (name) => ai().queryByRole('button', { name });
const posts = (fake) => fake.calls.filter((c) => c.method === 'POST');

describe('skill guidance page', () => {
  it('shows facts and rule-based suggestions, wording no results as unknown', async () => {
    await open();
    const standing = within(screen.getByRole('region', { name: 'Where you stand' }));
    expect(standing.getByText('1 of 2 assessed passed')).toBeInTheDocument();
    expect(standing.getByText(/nothing is known either way/)).toBeInTheDocument();
    expect(standing.getByText(/can’t be reached yet/)).toBeInTheDocument();
    const list = within(screen.getByRole('region', { name: 'Suggested challenges' }));
    expect(list.getByRole('link', { name: 'Merge Intervals' })).toHaveAttribute(
      'href',
      '/challenges/merge-intervals',
    );
    expect(list.getByText(/Based on: Sorting/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('%');
  });

  it('shows loading, then an error that can be retried', async () => {
    let down = true;
    installStudentBackend({
      routes: {
        'GET /insights/me': () => (down ? fail(500, 'INTERNAL', 'x') : ok(overview())),
      },
    });
    renderApp('/student/insights');
    const retry = await screen.findByRole('button', { name: 'Try again' });
    down = false;
    fireEvent.click(retry);
    expect(await screen.findByRole('heading', { name: 'Where you stand' })).toBeInTheDocument();
  });

  it('sends nothing until the student ticks the agreement', async () => {
    const fake = await open(overview(), {
      'POST /insights/me/analysis': () => ok(done()),
    });
    expect(ai().getByText(/sends the following to Anthropic/)).toBeInTheDocument();
    expect(button('Generate guidance')).toBeDisabled();
    expect(posts(fake)).toHaveLength(0);
    fireEvent.click(ai().getByRole('checkbox'));
    fireEvent.click(button('Generate guidance'));
    expect(await screen.findByText('You are building up sorting.')).toBeInTheDocument();
    expect(posts(fake)[0].body).toEqual({ consent: { version: '2026-12', adult: true } });
    expect(ai().getByText(/AI-generated guidance based on your evidence/)).toBeInTheDocument();
  });

  it('renders AI text as text', async () => {
    await open(done());
    expect(ai().getByText('<b>AI reason</b>')).toBeInTheDocument();
    expect(button('Refresh guidance')).toBeNull();
  });

  it('says when guidance is out of date and refreshes it', async () => {
    const fake = await open(done('OUTDATED'), {
      'POST /insights/me/analysis': () => ok(done()),
    });
    expect(ai().getByText('Out of date')).toBeInTheDocument();
    fireEvent.click(button('Refresh guidance'));
    expect(await screen.findByRole('button', { name: /withdraw/ })).toBeInTheDocument();
    expect(posts(fake)[0].body).toEqual({});
  });

  it.each([
    [429, 'RATE_LIMITED', 'x', /reached the limit/],
    [502, 'AI_INVALID_RESPONSE', 'The AI answer could not be used.', /could not be used/],
    [503, 'AI_UNAVAILABLE', 'AI explanations are unavailable right now.', /unavailable right now/],
  ])('explains a %i and lets the student try again', async (status, code, message, shown) => {
    await open(overview({ ai: { ...READY, state: 'NOT_GENERATED', consented: true } }), {
      'POST /insights/me/analysis': () => fail(status, code, message),
    });
    fireEvent.click(button('Generate guidance'));
    expect(await ai().findByText(shown)).toBeInTheDocument();
    expect(button('Generate guidance')).toBeEnabled();
  });

  it.each([
    [{ state: 'UNAVAILABLE', consented: false }, /aren’t available/],
    [{ ...READY, blocked: 'NOTHING_TO_ANALYZE' }, /nothing to explain yet/],
    [{ ...READY, blocked: 'EVIDENCE_PENDING' }, /being recalculated/],
  ])('offers no generation when %o', async (state, shown) => {
    await open(overview({ ai: state }));
    expect(ai().getByText(shown)).toBeInTheDocument();
    expect(button('Generate guidance')).toBeNull();
  });

  it('withdraws only after confirming', async () => {
    const fake = await open(done(), { 'DELETE /insights/me/analysis': () => noContent() });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(button(/withdraw/));
    expect(fake.calls.some((c) => c.method === 'DELETE')).toBe(false);
    confirm.mockReturnValue(true);
    fireEvent.click(button(/withdraw/));
    await vi.waitFor(() => expect(fake.calls.some((c) => c.method === 'DELETE')).toBe(true));
  });

  it('is linked from the dashboard', async () => {
    installStudentBackend({ routes: { 'GET /insights/me': () => ok(overview()) } });
    const { router } = renderApp('/student');
    fireEvent.click(await screen.findByRole('link', { name: 'Open skill guidance' }));
    expect(
      await screen.findByRole('heading', { name: 'Skill guidance', level: 1 }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/student/insights');
  });

  it('is for students only', async () => {
    const fake = installStudentBackend({ user: employer });
    const { router } = renderApp('/student/insights');
    await vi.waitFor(() => expect(router.state.location.pathname).not.toBe('/student/insights'));
    expect(fake.calls.some((c) => c.path === '/insights/me')).toBe(false);
  });
});
