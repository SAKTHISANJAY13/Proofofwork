import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { NETWORK_ERROR, baseRoutes, fail, installFakeBackend, ok } from '../../test/fakeBackend.js';

const TOKEN = 'Abc_-123'.repeat(5) + 'xyz'; // 43 characters
const publicProfile = {
  fullName: 'Ada Lovelace',
  headline: 'CS undergrad',
  bio: 'I like graphs.',
  location: 'Chennai, India',
  education: {
    institution: 'Anna University',
    degree: 'B.E.',
    fieldOfStudy: 'CSE',
    graduationYear: 2027,
  },
  links: { github: 'https://github.com/ada', linkedin: null, portfolio: null },
  claimedSkills: [{ name: 'C++', category: 'Languages', evidenceStatus: 'CLAIMED' }],
  disclaimer: 'Claimed skills are self-reported and have not been verified by ProofWork.',
};

function backend(handler = () => ok(publicProfile)) {
  return installFakeBackend(baseRoutes({ 'GET /public/profile': handler }));
}
const publicCalls = (fake) => fake.calls.filter((c) => c.path.startsWith('/public'));

describe('public profile page', () => {
  it('sends the token only in X-Profile-Token and removes it from the address bar', async () => {
    const fake = backend();
    const { router } = renderApp(`/p#${TOKEN}`);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Ada Lovelace' }),
    ).toBeInTheDocument();

    for (const call of publicCalls(fake)) {
      expect(call.headers['X-Profile-Token']).toBe(TOKEN);
      expect(call.path).toBe('/public/profile');
      expect(call.params).toBeUndefined();
      expect(call.withCredentials).toBe(false);
    }
    // No other request carries it.
    for (const call of fake.calls.filter((c) => !c.path.startsWith('/public'))) {
      expect(JSON.stringify(call)).not.toContain(TOKEN);
    }
    expect(router.state.location).toMatchObject({
      pathname: '/p',
      hash: '',
      search: '',
      state: null,
    });
    expect(
      JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
    ).not.toContain(TOKEN);
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });

  it('also strips any query string', async () => {
    backend();
    const { router } = renderApp(`/p?utm=x#${TOKEN}`);
    await screen.findByRole('heading', { level: 1 });
    expect(router.state.location.search).toBe('');
  });

  it('shows the read-only profile with the self-reported disclaimer and noindex', async () => {
    backend();
    renderApp(`/p#${TOKEN}`);
    await screen.findByRole('heading', { level: 1 });
    expect(screen.getByText(publicProfile.disclaimer)).toBeInTheDocument();
    expect(screen.getByText('Claimed')).toBeInTheDocument();
    expect(screen.getByText('Anna University')).toBeInTheDocument();
    expect(screen.getByText('Chennai, India')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /edit|remove|save/i })).toBeNull();
    expect(document.querySelector('meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex, nofollow',
    );
    expect(screen.getByRole('link', { name: /github\.com\/ada/ })).toHaveAttribute(
      'rel',
      'noopener noreferrer nofollow',
    );
  });

  it('renders only the public fields, even if a response carried more, and only https links', async () => {
    backend(() =>
      ok({
        ...publicProfile,
        email: 'secret@example.com',
        userId: 'user-123',
        visibility: { discoverable: true },
        links: { github: 'javascript:alert(1)', linkedin: null, portfolio: null },
      }),
    );
    renderApp(`/p#${TOKEN}`);
    await screen.findByRole('heading', { level: 1 });
    expect(document.body).not.toHaveTextContent(/secret@example\.com|user-123|discoverable/);
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it('omits sections that are empty', async () => {
    backend(() =>
      ok({
        ...publicProfile,
        bio: null,
        education: null,
        location: null,
        headline: null,
        links: { github: null, linkedin: null, portfolio: null },
        claimedSkills: [],
      }),
    );
    renderApp(`/p#${TOKEN}`);
    await screen.findByRole('heading', { level: 1 });
    for (const name of ['About', 'Education', 'Links'])
      expect(screen.queryByRole('heading', { name })).toBeNull();
    expect(screen.getByText('No skills listed yet.')).toBeInTheDocument();
  });

  it('explains a revoked, replaced or unknown link', async () => {
    backend(() => fail(404, 'NOT_FOUND', 'This profile is not available.'));
    renderApp(`/p#${TOKEN}`);
    expect(
      await screen.findByRole('heading', { name: "This profile isn't available" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/revoked or replaced/)).toBeInTheDocument();
  });

  it('with no token: asks for the full link and calls nothing', async () => {
    const fake = backend();
    renderApp('/p');
    expect(
      await screen.findByRole('heading', { name: 'This link is incomplete' }),
    ).toBeInTheDocument();
    expect(publicCalls(fake)).toHaveLength(0);
  });

  it('with a malformed token: rejects it without calling, and still cleans the address', async () => {
    const fake = backend();
    const { router } = renderApp('/p#not-a-token');
    expect(await screen.findByText(/The link is not valid/)).toBeInTheDocument();
    expect(publicCalls(fake)).toHaveLength(0);
    expect(router.state.location.hash).toBe('');
  });

  it('after a network error or rate limit, retries with the token kept in memory', async () => {
    let mode = 'down';
    const fake = backend(() =>
      mode === 'down'
        ? NETWORK_ERROR
        : mode === 'limited'
          ? fail(429, 'RATE_LIMITED')
          : ok(publicProfile),
    );
    renderApp(`/p#${TOKEN}`);
    expect(await screen.findByText("Couldn't load this profile")).toBeInTheDocument();
    mode = 'limited';
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/too many attempts/i));
    mode = 'ok';
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(publicCalls(fake).at(-1).headers['X-Profile-Token']).toBe(TOKEN);
  });

  it('opening a different link while on the page loads that profile', async () => {
    const other = 'Z'.repeat(43);
    const fake = backend((call) =>
      ok({
        ...publicProfile,
        fullName: call.headers['X-Profile-Token'] === other ? 'Grace Hopper' : 'Ada Lovelace',
      }),
    );
    const { router } = renderApp(`/p#${TOKEN}`);
    await screen.findByRole('heading', { level: 1, name: 'Ada Lovelace' });
    await act(() => router.navigate(`/p#${other}`));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Grace Hopper' }),
    ).toBeInTheDocument();
    expect(router.state.location.hash).toBe('');
    expect(publicCalls(fake).at(-1).headers['X-Profile-Token']).toBe(other);
  });

  it('never writes the token to the console', async () => {
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    backend(() => fail(500, 'INTERNAL', 'boom'));
    renderApp(`/p#${TOKEN}`);
    await screen.findByText("Couldn't load this profile");
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN);
    vi.restoreAllMocks();
  });
});
