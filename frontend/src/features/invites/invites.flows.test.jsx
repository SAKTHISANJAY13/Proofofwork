import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import {
  NETWORK_ERROR,
  baseRoutes,
  employer,
  fail,
  installFakeBackend,
  noContent,
  ok,
  student,
} from '../../test/fakeBackend.js';
import { PREVIEW, makeOrg, signedIn } from '../../test/organizationBackend.js';
import { pendingInvite } from './pendingInvite.js';

afterEach(() => {
  vi.restoreAllMocks();
  pendingInvite.clear();
});

const TOKEN = 'Tz8kQm2vXc1rYp9sLd4fGh7jKn0bVe6uWa3iOx5tRqE';
const invitee = { ...employer, id: 'u5', email: 'gina@example.com', fullName: 'Gina New' };
const invalid = () => fail(400, 'TOKEN_INVALID', 'This invitation is invalid or has expired.');

const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** A backend that starts signed out unless `user` is given. */
function backend({ user = null, routes = {} } = {}) {
  return installFakeBackend(
    baseRoutes({
      ...(user && signedIn(user)),
      'POST /invites/preview': () => ok(PREVIEW),
      'POST /invites/accept': () => ok({ organization: makeOrg(), role: 'RECRUITER' }),
      'GET /organizations/me': () => ok({ organization: makeOrg(), role: 'RECRUITER' }),
      ...routes,
    }),
  );
}

const openLink = (options, token = TOKEN) => {
  const fake = backend(options);
  return { fake, ...renderApp(`/invite#token=${token}`) };
};
const joinHeading = () => screen.findByRole('heading', { name: 'Join Acme Labs' });
const posts = (fake, path) => fake.calls.filter((c) => c.method === 'POST' && c.path === path);

describe('the token stays secret', () => {
  it('leaves the address bar at once and is sent only in the request body', async () => {
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map((method) =>
      vi.spyOn(console, method),
    );
    const { fake, router } = openLink({ user: invitee });
    await joinHeading();

    await waitFor(() => expect(router.state.location.hash).toBe(''));
    expect(router.state.location).toMatchObject({ pathname: '/invite', search: '', state: null });
    for (const call of posts(fake, '/invites/preview')) expect(call.body).toEqual({ token: TOKEN });
    for (const call of fake.calls) {
      expect(call.path).not.toContain(TOKEN);
      expect(JSON.stringify([call.params, call.headers])).not.toContain(TOKEN);
    }

    click('Accept invitation');
    expect(await screen.findByRole('heading', { name: "You've joined Acme Labs" })).toHaveFocus();
    expect(posts(fake, '/invites/accept')[0].body).toEqual({ token: TOKEN });

    expect(JSON.stringify({ ...localStorage })).toBe('{}');
    expect(JSON.stringify({ ...sessionStorage })).toBe('{}');
    expect(document.cookie).not.toContain(TOKEN);
    expect(document.body.innerHTML).not.toContain(TOKEN);
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN);
  });

  it('is forgotten once used', async () => {
    openLink({ user: invitee });
    await joinHeading();
    click('Accept invitation');
    await screen.findByRole('heading', { name: "You've joined Acme Labs" });
    expect(pendingInvite.get()).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to your organization' })).toHaveAttribute(
      'href',
      '/employer',
    );
  });
});

describe('signed out', () => {
  it('previews the invitation and offers both ways in', async () => {
    openLink();
    await joinHeading();
    expect(screen.getByText('Recruiter')).toBeInTheDocument();
    expect(screen.getByText('g***@example.com')).toBeInTheDocument();
    // One in the header, and one on the card that comes back to the invitation.
    expect(
      screen.getAllByRole('link', { name: 'Sign in' }).map((a) => a.getAttribute('href')),
    ).toContain('/login?next=%2Finvite');
    expect(screen.getByRole('link', { name: 'Create an employer account' })).toHaveAttribute(
      'href',
      '/register?role=EMPLOYER',
    );
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).toBeNull();
  });

  it('keeps the invitation while signing in, then accepts it', async () => {
    const { fake, router } = openLink({
      routes: { 'POST /auth/login': () => ok({ user: invitee }) },
    });
    await joinHeading();
    const links = screen.getAllByRole('link', { name: 'Sign in' });
    fireEvent.click(links.find((a) => a.getAttribute('href') === '/login?next=%2Finvite'));
    await screen.findByRole('heading', { name: 'Sign in to ProofWork' });
    type('Email', invitee.email);
    type('Password', 'correct horse battery staple');
    fireEvent.submit(screen.getByRole('button', { name: 'Sign in' }).closest('form'));

    await joinHeading();
    expect(router.state.location.pathname).toBe('/invite');
    expect(await screen.findByText(invitee.email)).toBeInTheDocument();
    click('Accept invitation');
    await screen.findByRole('heading', { name: "You've joined Acme Labs" });
    expect(posts(fake, '/invites/accept')[0].body).toEqual({ token: TOKEN });
  });

  it('creating an account preselects employer and says to reopen the link', async () => {
    const { router } = openLink({ routes: { 'POST /auth/register': () => ok({}, 202) } });
    await joinHeading();
    fireEvent.click(screen.getByRole('link', { name: 'Create an employer account' }));
    await screen.findByRole('heading', { name: 'Create your account' });
    expect(screen.getByRole('radio', { name: /Employer/ })).toBeChecked();
    type('Full name', 'Gina New');
    type('Email', invitee.email);
    type('Password', 'correct horse battery staple');
    click('Create account');
    await screen.findByRole('heading', { name: 'Check your email' });
    expect(screen.getByText(/open your invitation link/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/check-email');
  });
});

describe('signed in', () => {
  it('a student is told to use an employer account, and can switch', async () => {
    const { fake } = openLink({ user: student });
    await joinHeading();
    expect(screen.getByText('Employer accounts only')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).toBeNull();

    click('Sign out and switch account');
    expect(
      await screen.findByRole('link', { name: 'Create an employer account' }),
    ).toBeInTheDocument();
    expect(posts(fake, '/invites/accept')).toHaveLength(0);
    expect(pendingInvite.get()).toBe(TOKEN);
  });

  it('an unverified employer verifies first', async () => {
    let verified = false;
    openLink({
      user: invitee,
      routes: {
        'GET /auth/me': () => ok({ user: { ...invitee, emailVerified: verified } }),
        'POST /auth/verify-email/resend': () => noContent(),
      },
    });
    await joinHeading();
    expect(screen.getByText('Verify your email first')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).toBeNull();
    verified = true;
    click("I've verified my email");
    expect(await screen.findByRole('button', { name: 'Accept invitation' })).toBeInTheDocument();
  });

  it('the wrong address is explained, and the invitation is kept', async () => {
    openLink({
      user: invitee,
      routes: { 'POST /invites/accept': () => fail(403, 'INVITE_EMAIL_MISMATCH') },
    });
    await joinHeading();
    click('Accept invitation');
    expect(await screen.findByRole('alert')).toHaveTextContent('It was sent to g***@example.com');
    expect(screen.getByRole('button', { name: 'Sign out and switch account' })).toBeEnabled();
    expect(pendingInvite.get()).toBe(TOKEN);
  });

  it('someone already in an organization is told, with a way to it', async () => {
    openLink({
      user: invitee,
      routes: { 'POST /invites/accept': () => fail(409, 'ALREADY_MEMBER') },
    });
    await joinHeading();
    click('Accept invitation');
    expect(await screen.findByRole('alert')).toHaveTextContent('already belong');
    expect(screen.getByRole('link', { name: 'See your organization' })).toHaveAttribute(
      'href',
      '/employer',
    );
  });

  it('shows a temporary failure without losing the invitation', async () => {
    openLink({
      user: invitee,
      routes: { 'POST /invites/accept': () => fail(429, 'RATE_LIMITED') },
    });
    await joinHeading();
    click('Accept invitation');
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts');
    expect(screen.getByRole('button', { name: 'Accept invitation' })).toBeEnabled();
  });
});

describe('links that can’t be used', () => {
  const unusable = () => screen.findByRole('heading', { name: "This invitation can't be used" });

  it('expired, cancelled, used or unknown: one clear answer, and it is forgotten', async () => {
    openLink({ routes: { 'POST /invites/preview': invalid } });
    await unusable();
    expect(screen.getByText(/expired, been cancelled or already been used/)).toBeInTheDocument();
    await waitFor(() => expect(pendingInvite.get()).toBeNull());
  });

  it('one that stops working between preview and accept', async () => {
    openLink({ user: invitee, routes: { 'POST /invites/accept': invalid } });
    await joinHeading();
    click('Accept invitation');
    await unusable();
    expect(pendingInvite.get()).toBeNull();
  });

  it('a mangled link is rejected without asking the server', async () => {
    const { fake, router } = openLink({}, 'short');
    await unusable();
    expect(posts(fake, '/invites/preview')).toHaveLength(0);
    await waitFor(() => expect(router.state.location.hash).toBe(''));
  });

  it('visiting without a link asks for it', async () => {
    const fake = backend();
    renderApp('/invite');
    expect(
      await screen.findByRole('heading', { name: 'Open your invitation link' }),
    ).toBeInTheDocument();
    expect(posts(fake, '/invites/preview')).toHaveLength(0);
  });

  it('a network failure can be retried', async () => {
    let down = true;
    openLink({
      routes: { 'POST /invites/preview': () => (down ? NETWORK_ERROR : ok(PREVIEW)) },
    });
    expect(await screen.findByText("Couldn't check the invitation")).toBeInTheDocument();
    down = false;
    click('Try again');
    expect(await joinHeading()).toBeInTheDocument();
  });

  it('opening a second link replaces the first', async () => {
    const second = `${TOKEN.slice(0, -1)}Z`;
    const { fake, router } = openLink();
    await joinHeading();
    await router.navigate(`/invite#token=${second}`);
    await waitFor(() =>
      expect(posts(fake, '/invites/preview').at(-1).body).toEqual({ token: second }),
    );
    expect(pendingInvite.get()).toBe(second);
    await waitFor(() => expect(router.state.location.hash).toBe(''));
  });
});
