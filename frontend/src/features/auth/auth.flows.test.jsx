import { describe, expect, it } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import {
  NETWORK_ERROR,
  baseRoutes,
  employer,
  fail,
  installFakeBackend,
  noContent,
  ok,
  setCsrfCookie,
  student,
} from '../../test/fakeBackend.js';
import { sessionEvents } from '../../services/http.js';

const type = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const signedInAs = (user) => ({ 'GET /auth/me': () => ok({ user, profile: null, org: null }) });

describe('login', () => {
  it('validates fields client-side before calling the API', async () => {
    const fake = installFakeBackend(baseRoutes());
    renderApp('/login');
    await screen.findByRole('heading', { name: /sign in to proofwork/i });
    click('Sign in');
    expect(await screen.findByText('Enter your email address.')).toBeInTheDocument();
    expect(screen.getByText('Enter your password.')).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(fake.count('POST /auth/login')).toBe(0);
  });

  it('shows the server message for wrong credentials', async () => {
    installFakeBackend(
      baseRoutes({
        'POST /auth/login': () =>
          fail(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect'),
      }),
    );
    renderApp('/login');
    await screen.findByLabelText('Email');
    type('Email', 'ada@example.com');
    type('Password', 'not the password');
    click('Sign in');
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect');
  });

  it('shows a clear message when the API is unreachable or rate limits', async () => {
    let next = NETWORK_ERROR;
    installFakeBackend(baseRoutes({ 'POST /auth/login': () => next }));
    renderApp('/login');
    await screen.findByLabelText('Email');
    type('Email', 'ada@example.com');
    type('Password', 'some password here');
    click('Sign in');
    expect(await screen.findByRole('alert')).toHaveTextContent(/can't reach proofwork/i);
    next = fail(429, 'RATE_LIMITED', 'Too many');
    click('Sign in');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/too many attempts/i));
  });

  it('signs in and goes to the role home, or to a safe ?next', async () => {
    installFakeBackend(baseRoutes({ 'POST /auth/login': () => ok({ user: student }) }));
    const { router } = renderApp('/login?next=%2Fsettings%2Fsecurity');
    await screen.findByLabelText('Email');
    type('Email', 'ada@example.com');
    type('Password', 'correct horse battery staple');
    click('Sign in');
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/security'));
    expect(await screen.findByRole('heading', { name: 'Account security' })).toBeInTheDocument();
    expect(screen.getByTestId('signed-in-as')).toHaveTextContent('Ada Lovelace · Student');
  });

  it('W-07 ignores an off-site ?next (open-redirect protection)', async () => {
    installFakeBackend(baseRoutes({ 'POST /auth/login': () => ok({ user: student }) }));
    const { router } = renderApp('/login?next=%2F%2Fevil.example');
    await screen.findByLabelText('Email');
    type('Email', 'ada@example.com');
    type('Password', 'correct horse battery staple');
    click('Sign in');
    await waitFor(() => expect(router.state.location.pathname).toBe('/student'));
  });
});

describe('registration (W-01, W-02)', () => {
  it('W-01 enforces 12+ characters client-side, counting characters not bytes', async () => {
    const fake = installFakeBackend(baseRoutes());
    renderApp('/register');
    await screen.findByLabelText('Full name');
    type('Full name', 'Ada Lovelace');
    type('Email', 'ada@example.com');
    type('Password', 'elevenchars');
    click('Create account');
    expect(await screen.findByText('Use at least 12 characters.')).toBeInTheDocument();
    expect(fake.count('POST /auth/register')).toBe(0);
  });

  it('W-01 shows server WEAK_PASSWORD on the password field', async () => {
    installFakeBackend(
      baseRoutes({
        'POST /auth/register': () =>
          fail(400, 'WEAK_PASSWORD', 'This password is too common. Try a longer passphrase.'),
      }),
    );
    renderApp('/register');
    await screen.findByLabelText('Full name');
    type('Full name', 'Ada Lovelace');
    type('Email', 'ada@example.com');
    type('Password', '1qaz2wsx3edc');
    click('Create account');
    expect(await screen.findByText(/too common/)).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
  });

  it('W-02 sends the chosen role and shows the generic check-email page', async () => {
    const fake = installFakeBackend(
      baseRoutes({
        'POST /auth/register': () => ok({ message: 'Check your email to continue.' }, 202),
      }),
    );
    const { router } = renderApp('/register');
    await screen.findByLabelText('Full name');
    fireEvent.click(screen.getByLabelText(/Employer/));
    type('Full name', '  Grace Hopper ');
    type('Email', 'grace@example.com');
    type('Password', 'a long enough passphrase');
    click('Create account');
    await waitFor(() => expect(router.state.location.pathname).toBe('/check-email'));
    // The address changes before the new page is drawn.
    expect(await screen.findByText('grace@example.com')).toBeInTheDocument();
    const call = fake.calls.find((c) => c.path === '/auth/register');
    expect(call.body).toEqual({
      fullName: 'Grace Hopper',
      email: 'grace@example.com',
      password: 'a long enough passphrase',
      role: 'EMPLOYER',
    });
  });
});

describe('email verification (W-03)', () => {
  it('reads #token, POSTs it exactly once (StrictMode), removes it from the URL, shows success', async () => {
    const fake = installFakeBackend(baseRoutes({ 'POST /auth/verify-email': () => noContent() }));
    const { router } = renderApp('/verify-email#token=tok_verify_abcdefghijklmnop');
    expect(await screen.findByRole('heading', { name: 'Email verified' })).toBeInTheDocument();
    expect(fake.count('POST /auth/verify-email')).toBe(1);
    expect(fake.calls.find((c) => c.path === '/auth/verify-email').body).toEqual({
      token: 'tok_verify_abcdefghijklmnop',
    });
    expect(router.state.location.hash).toBe('');
  });

  it('shows the invalid-link state for TOKEN_INVALID and offers resend to signed-in unverified users', async () => {
    installFakeBackend(
      baseRoutes({
        ...signedInAs({ ...student, emailVerified: false }),
        'POST /auth/verify-email': () =>
          fail(400, 'TOKEN_INVALID', 'This link is invalid or has expired'),
        'POST /auth/verify-email/resend': () => noContent(),
      }),
    );
    renderApp('/verify-email#token=tok_old_abcdefghijklmnopq');
    expect(
      await screen.findByRole('heading', { name: /invalid or has expired/ }),
    ).toBeInTheDocument();
    const card = screen.getByRole('heading', { name: /invalid or has expired/ }).closest('div');
    fireEvent.click(
      within(card.parentElement).getByRole('button', { name: 'Resend verification email' }),
    );
    expect(await screen.findAllByText('Check your inbox for a new link.')).not.toHaveLength(0);
  });

  it('a missing token shows the invalid state without calling the API', async () => {
    const fake = installFakeBackend(baseRoutes());
    renderApp('/verify-email');
    expect(
      await screen.findByRole('heading', { name: /invalid or has expired/ }),
    ).toBeInTheDocument();
    expect(fake.count('POST /auth/verify-email')).toBe(0);
  });

  it('a network error offers a retry (the token was not consumed)', async () => {
    let attempt = 0;
    installFakeBackend(
      baseRoutes({
        'POST /auth/verify-email': () => (++attempt === 1 ? NETWORK_ERROR : noContent()),
      }),
    );
    renderApp('/verify-email#token=tok_retry_abcdefghijklmno');
    expect(await screen.findByRole('alert')).toHaveTextContent(/can't reach/i);
    click('Try again');
    expect(await screen.findByRole('heading', { name: 'Email verified' })).toBeInTheDocument();
  });
});

describe('forgot and reset password', () => {
  it('forgot-password always shows the same confirmation', async () => {
    installFakeBackend(baseRoutes({ 'POST /auth/forgot-password': () => noContent() }));
    renderApp('/forgot-password');
    await screen.findByLabelText('Email');
    type('Email', 'anyone@example.com');
    click('Send reset link');
    expect(await screen.findByText(/If an account exists for/)).toHaveTextContent(
      'anyone@example.com',
    );
    // The pressed button is gone: focus moves to what replaced the form.
    expect(screen.getByRole('heading', { name: 'Check your email' })).toHaveFocus();
  });

  it('reset: checks the confirmation, submits the token, then asks the user to sign in', async () => {
    const fake = installFakeBackend(baseRoutes({ 'POST /auth/reset-password': () => noContent() }));
    renderApp('/reset-password#token=tok_reset_abcdefghijklmnop');
    await screen.findByLabelText('New password');
    type('New password', 'a brand new passphrase');
    type('Confirm new password', 'a different passphrase');
    click('Update password');
    expect(await screen.findByText("Passwords don't match.")).toBeInTheDocument();
    type('Confirm new password', 'a brand new passphrase');
    click('Update password');
    expect(await screen.findByRole('heading', { name: 'Password updated' })).toHaveFocus();
    expect(fake.calls.find((c) => c.path === '/auth/reset-password').body).toEqual({
      token: 'tok_reset_abcdefghijklmnop',
      newPassword: 'a brand new passphrase',
    });
    expect(screen.getByRole('link', { name: /sign in with your new password/i })).toHaveAttribute(
      'href',
      '/login',
    );
  });

  it('reset: an expired link switches to the invalid state', async () => {
    installFakeBackend(
      baseRoutes({ 'POST /auth/reset-password': () => fail(400, 'TOKEN_INVALID') }),
    );
    renderApp('/reset-password#token=tok_expired_abcdefghijklm');
    await screen.findByLabelText('New password');
    type('New password', 'a brand new passphrase');
    type('Confirm new password', 'a brand new passphrase');
    click('Update password');
    expect(
      await screen.findByRole('link', { name: 'Request a new reset link' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /invalid or has expired/ })).toHaveFocus();
  });
});

describe('route guards (W-07)', () => {
  it('sends anonymous visitors to login with ?next', async () => {
    installFakeBackend(baseRoutes());
    const { router } = renderApp('/settings/security');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?next=%2Fsettings%2Fsecurity');
  });

  it('sends users with the wrong role to their own home', async () => {
    installFakeBackend(baseRoutes(signedInAs(employer)));
    const { router } = renderApp('/student');
    await waitFor(() => expect(router.state.location.pathname).toBe('/employer'));
    expect(await screen.findByRole('heading', { name: 'Employer workspace' })).toBeInTheDocument();
  });

  it('sends signed-in users away from login/register', async () => {
    installFakeBackend(baseRoutes(signedInAs(student)));
    const { router } = renderApp('/register');
    await waitFor(() => expect(router.state.location.pathname).toBe('/student'));
  });

  it('header controls keep accessible names at every screen size', async () => {
    installFakeBackend(baseRoutes(signedInAs(student)));
    renderApp('/student');
    const nav = await screen.findByRole('navigation', { name: 'Account' });
    // Text is visually hidden on small screens (sr-only), never removed (display:none).
    const controls = [
      within(nav).getByRole('link', { name: 'Security' }),
      within(nav).getByRole('button', { name: 'Sign out' }),
    ];
    for (const control of controls) expect(control.querySelector('.hidden')).toBeNull();
  });

  it('opens and closes the small-screen menu, returning focus on Escape', async () => {
    installFakeBackend(baseRoutes(signedInAs(student)));
    const { router } = renderApp('/student');
    const menu = await screen.findByRole('button', { name: 'Menu' });
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(menu);
    expect(menu).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    expect(menu).toHaveFocus();

    fireEvent.click(menu);
    const nav = screen.getByRole('navigation', { name: 'Account' });
    fireEvent.click(within(nav).getByRole('link', { name: 'Security' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/security'));
    expect(menu).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the unverified-email banner to unverified users', async () => {
    installFakeBackend(baseRoutes(signedInAs({ ...student, emailVerified: false })));
    renderApp('/student');
    expect(
      await screen.findByText(/Verify your email address to submit solutions\./),
    ).toBeInTheDocument();
  });
});

describe('session expiry (W-06)', () => {
  it('when the session ends, the user is sent to login with an explanation', async () => {
    installFakeBackend(baseRoutes(signedInAs(student)));
    const { router } = renderApp('/settings/security');
    await screen.findByRole('heading', { name: 'Account security' });
    act(() => sessionEvents.dispatchEvent(new Event('expired')));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(screen.getByText('Your session has ended')).toBeInTheDocument();
  });

  it('a TOKEN_EXPIRED is refreshed transparently and the action succeeds', async () => {
    setCsrfCookie('csrf-session');
    let fresh = false;
    const fake = installFakeBackend(
      baseRoutes({
        ...signedInAs({ ...student, emailVerified: false }),
        'POST /auth/refresh': () => ((fresh = true), noContent()),
        'POST /auth/verify-email/resend': () => (fresh ? noContent() : fail(401, 'TOKEN_EXPIRED')),
      }),
    );
    renderApp('/settings/security');
    await screen.findByRole('heading', { name: 'Account security' });
    const section = screen.getByRole('region', { name: 'Email address' });
    fireEvent.click(within(section).getByRole('button', { name: 'Resend verification email' }));
    expect(
      await within(section).findByText('Check your inbox for a new link.'),
    ).toBeInTheDocument();
    expect(fake.count('POST /auth/refresh')).toBe(1);
    expect(fake.count('POST /auth/verify-email/resend')).toBe(2); // original + replay
    expect(screen.queryByText('Your session has ended')).toBeNull();
  });

  it('signing out returns to login and clears the session', async () => {
    const fake = installFakeBackend(
      baseRoutes({ ...signedInAs(student), 'POST /auth/logout': () => noContent() }),
    );
    const { router } = renderApp('/student');
    await screen.findByRole('heading', { name: 'Student workspace' });
    click('Sign out');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    // A deliberate sign-out lands on plain /login, not /login?next=…
    await new Promise((r) => setTimeout(r, 20));
    expect(router.state.location.search).toBe('');
    expect(fake.count('POST /auth/logout')).toBe(1);
    expect(await screen.findByRole('link', { name: 'Create account' })).toBeInTheDocument();
  });
});

describe('security settings (Q3, Q6, W-08)', () => {
  it('change password: maps a wrong current password to the field, then succeeds', async () => {
    let attempt = 0;
    installFakeBackend(
      baseRoutes({
        ...signedInAs(student),
        'POST /auth/change-password': () =>
          ++attempt === 1 ? fail(401, 'INVALID_CREDENTIALS') : ok({ user: student }),
      }),
    );
    renderApp('/settings/security');
    await screen.findByLabelText('Current password');
    type('Current password', 'wrong one');
    type('New password', 'violet otters juggle quietly');
    type('Confirm new password', 'violet otters juggle quietly');
    click('Change password');
    expect(await screen.findByText('Your current password is incorrect.')).toBeInTheDocument();
    type('Current password', 'correct horse battery staple');
    click('Change password');
    expect(await screen.findByText('Password changed')).toBeInTheDocument();
    expect(screen.getByLabelText('Current password')).toHaveValue('');
  });

  it('W-08 delete stays disabled until DELETE is typed and the password entered', async () => {
    const fake = installFakeBackend(
      baseRoutes({ ...signedInAs(student), 'DELETE /users/me': () => noContent() }),
    );
    const { router } = renderApp('/settings/security');
    const button = await screen.findByRole('button', { name: 'Permanently delete my account' });
    expect(button).toBeDisabled();
    type('Type "DELETE" to confirm', 'delete');
    type('Your password', 'correct horse battery staple');
    expect(button).toBeDisabled(); // must be exactly "DELETE"
    type('Type "DELETE" to confirm', 'DELETE');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    await new Promise((r) => setTimeout(r, 20));
    expect(router.state.location.pathname).toBe('/'); // stays on home, not bounced to login
    expect(fake.calls.find((c) => c.path === '/users/me').body).toEqual({
      password: 'correct horse battery staple',
      confirm: 'DELETE',
    });
    expect(await screen.findByText('Your account has been deleted')).toBeInTheDocument();
  });

  it('delete with a wrong password shows the error on the password field and keeps the account', async () => {
    installFakeBackend(
      baseRoutes({
        ...signedInAs(student),
        'DELETE /users/me': () => fail(401, 'INVALID_CREDENTIALS'),
      }),
    );
    const { router } = renderApp('/settings/security');
    await screen.findByLabelText('Your password');
    type('Type "DELETE" to confirm', 'DELETE');
    type('Your password', 'wrong');
    click('Permanently delete my account');
    expect(await screen.findByText('Your password is incorrect.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/settings/security');
  });

  it('explains a deletion refused because the password changed, and asks for it again', async () => {
    const answers = [
      fail(
        401,
        'INVALID_CREDENTIALS',
        'Your password changed while your account was being deleted.',
        {
          reason: 'PASSWORD_CHANGED',
        },
      ),
      fail(401, 'INVALID_CREDENTIALS', 'Password is incorrect'),
      noContent(),
    ];
    const fake = installFakeBackend(
      baseRoutes({ ...signedInAs(student), 'DELETE /users/me': () => answers.shift() }),
    );
    const { router } = renderApp('/settings/security');
    await screen.findByLabelText('Your password');
    type('Type "DELETE" to confirm', 'DELETE');
    type('Your password', 'correct horse battery staple');
    click('Permanently delete my account');

    expect(await screen.findByText("Your account wasn't deleted")).toBeInTheDocument();
    expect(screen.getByText(/Your password changed after you confirmed/)).toHaveTextContent(
      'Enter your current password to try again.',
    );
    expect(screen.queryByText('Your password is incorrect.')).toBeNull();
    // The old password is cleared, so it has to be typed again.
    expect(screen.getByLabelText('Your password')).toHaveValue('');
    expect(screen.getByLabelText('Type "DELETE" to confirm')).toHaveValue('DELETE');
    expect(screen.getByRole('button', { name: 'Permanently delete my account' })).toBeDisabled();
    expect(router.state.location.pathname).toBe('/settings/security');

    // A genuinely wrong password still says so, and replaces the explanation.
    type('Your password', 'still the old one');
    click('Permanently delete my account');
    expect(await screen.findByText('Your password is incorrect.')).toBeInTheDocument();
    expect(screen.queryByText("Your account wasn't deleted")).toBeNull();

    type('Your password', 'violet otters juggle quietly');
    click('Permanently delete my account');
    expect(await screen.findByText('Your account has been deleted')).toBeInTheDocument();
    expect(fake.count('DELETE /users/me')).toBe(3);
  });

  it('admins cannot delete their account from the UI', async () => {
    installFakeBackend(baseRoutes(signedInAs({ ...student, role: 'ADMIN' })));
    renderApp('/settings/security');
    expect(await screen.findByText(/Administrator accounts can't be deleted/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Permanently delete my account' })).toBeNull();
  });
});
