import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { fail } from '../../test/fakeBackend.js';
import { installStudentBackend, makeProfile } from '../../test/studentBackend.js';

afterEach(() => vi.restoreAllMocks());

const visibility = () => screen.getByRole('region', { name: 'Visibility' });
const toggle = () => screen.getByRole('switch', { name: 'Let verified employers discover me' });
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const linkInput = () => screen.getByLabelText('Your public profile link');

async function open(options) {
  const fake = installStudentBackend(options);
  const utils = renderApp('/student/profile');
  await screen.findByRole('region', { name: 'Visibility' });
  return { fake, ...utils };
}
const stored = () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });

describe('discoverability', () => {
  it('turns on and off, and says what it does', async () => {
    const { fake } = await open();
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
    expect(visibility()).toHaveTextContent(
      'Never your email, code, submissions, or which challenges',
    );
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-checked', 'true'));
    expect(screen.getByText('Discoverable by employers: on')).toBeInTheDocument();
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-checked', 'false'));
    const bodies = fake.calls
      .filter((c) => c.path === '/students/me/visibility')
      .map((c) => c.body);
    expect(bodies).toEqual([{ discoverable: true }, { discoverable: false }]);
  });

  it('is blocked for unverified emails when off, with a way to verify', async () => {
    const { fake } = await open({ profile: makeProfile({ emailVerified: false }) });
    expect(toggle()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Create public link' })).toBeDisabled();
    expect(
      within(visibility()).getByText('Verify your email to share your profile'),
    ).toBeInTheDocument();
    expect(
      within(visibility()).getByRole('button', { name: 'Resend verification email' }),
    ).toBeInTheDocument();
    expect(fake.count('PATCH /students/me/visibility')).toBe(0);
  });

  it('an unverified student can still turn sharing off', async () => {
    const { fake } = await open({
      profile: makeProfile({
        emailVerified: false,
        visibility: {
          discoverable: true,
          publicLink: { active: true, createdAt: '2026-11-01T00:00:00Z' },
        },
      }),
    });
    expect(toggle()).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Revoke link' })).toBeEnabled();
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-checked', 'false'));
    // Turning discoverability off leaves the public link alone, as the server does.
    expect(screen.getByRole('button', { name: 'Revoke link' })).toBeInTheDocument();
    expect(fake.count('DELETE /students/me/public-link')).toBe(0);
  });

  it('shows EMAIL_NOT_VERIFIED from the server and keeps the switch off', async () => {
    await open({
      routes: {
        'PATCH /students/me/visibility': () =>
          fail(403, 'EMAIL_NOT_VERIFIED', 'Verify your email address before sharing your profile.'),
      },
    });
    fireEvent.click(toggle());
    expect(
      await within(visibility()).findByText(/Verify your email address before/),
    ).toBeInTheDocument();
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
  });
});

describe('public link', () => {
  it('explains what is shown, creates a link, shows it once, and copies it', async () => {
    const writeText = vi.fn().mockResolvedValue();
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { fake } = await open();
    expect(visibility()).toHaveTextContent('Never shown: your email address');
    expect(visibility()).toHaveTextContent('No public link.');
    click('Create public link');
    const expected = `${window.location.origin}/p#${'1'.repeat(43)}`;
    await waitFor(() => expect(linkInput()).toHaveValue(expected));
    expect(visibility()).toHaveTextContent("It's shown only once");
    click('Copy link');
    expect(await screen.findByText('Link copied.')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(expected);
    expect(stored()).not.toContain('1'.repeat(43)); // never persisted
    expect(fake.count('POST /students/me/public-link')).toBe(1);
    vi.unstubAllGlobals();
  });

  it('selects the link for manual copy if the clipboard is unavailable', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    await open();
    click('Create public link');
    await screen.findByLabelText('Your public profile link');
    click('Copy link');
    expect(await screen.findByText(/Press Ctrl\+C/)).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('asks before replacing an active link, then shows the new one', async () => {
    const { fake } = await open({
      profile: makeProfile({
        visibility: {
          discoverable: false,
          publicLink: { active: true, createdAt: '2026-11-01T00:00:00Z' },
        },
      }),
    });
    expect(visibility()).toHaveTextContent('A public link is active');
    expect(screen.queryByLabelText('Your public profile link')).toBeNull(); // never shown again
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    click('Create a new link');
    expect(confirm.mock.calls[0][0]).toMatch(/stop working immediately/);
    expect(fake.count('POST /students/me/public-link')).toBe(0);
    confirm.mockReturnValue(true);
    click('Create a new link');
    await screen.findByLabelText('Your public profile link');
    expect(fake.count('POST /students/me/public-link')).toBe(1);
  });

  it('revokes after confirmation and stops showing the link', async () => {
    const { fake } = await open();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    click('Create public link');
    await screen.findByLabelText('Your public profile link');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Revoke link' })).toBeEnabled());
    click('Revoke link');
    await waitFor(() => expect(visibility()).toHaveTextContent('No public link.'));
    expect(screen.queryByLabelText('Your public profile link')).toBeNull();
    expect(fake.count('DELETE /students/me/public-link')).toBe(1);
  });

  it('warns before leaving with a link that was not copied', async () => {
    const { router } = await open();
    click('Create public link');
    await screen.findByLabelText('Your public profile link');
    await act(async () => {}); // let the "unsaved link" effect register the guard
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('link', { name: 'Security' }));
    await waitFor(() =>
      expect(confirm.mock.calls[0]?.[0]).toMatch(/haven't copied your new public link/),
    );
    expect(router.state.location.pathname).toBe('/student/profile');
  });

  it('shows creation failures', async () => {
    await open({
      routes: { 'POST /students/me/public-link': () => fail(503, 'SERVICE_UNAVAILABLE') },
    });
    click('Create public link');
    expect(await within(visibility()).findByText(/temporarily unavailable/)).toBeInTheDocument();
  });
});
