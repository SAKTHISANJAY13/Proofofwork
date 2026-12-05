import { describe, expect, it, vi, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { sessionEvents } from '../../services/http.js';
import { renderApp } from '../../test/renderApp.jsx';
import {
  NETWORK_ERROR,
  employer,
  fail,
  installFakeBackend,
  baseRoutes,
  ok,
  noContent,
} from '../../test/fakeBackend.js';
import { installStudentBackend, makeProfile } from '../../test/studentBackend.js';

afterEach(() => vi.restoreAllMocks());

const type = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const section = (name) => screen.getByRole('region', { name });
const patches = (fake) =>
  fake.calls.filter((c) => c.method === 'PATCH' && c.path === '/students/me/profile');

async function openProfile(options) {
  const fake = installStudentBackend(options);
  const utils = renderApp('/student/profile');
  await screen.findByRole('heading', { level: 1, name: /ada/i });
  return { fake, ...utils };
}

describe('viewing the profile', () => {
  it('shows every part of the profile, completion and discoverability', async () => {
    await openProfile();
    const basic = section('Basic info');
    expect(within(basic).getByText('CS undergrad')).toBeInTheDocument();
    expect(within(basic).getByText('Chennai, India')).toBeInTheDocument();
    expect(within(section('Education')).getByText('Anna University')).toBeInTheDocument();
    expect(within(section('Education')).getByText('2027')).toBeInTheDocument();
    const github = within(section('Links')).getByRole('link', { name: /github\.com\/ada/ });
    expect(github).toHaveAttribute('rel', 'noopener noreferrer nofollow');
    expect(screen.getByRole('progressbar', { name: 'Profile completion' })).toHaveAttribute(
      'aria-valuenow',
      '60',
    );
    expect(screen.getByText('Discoverable by employers: off')).toBeInTheDocument();
    expect(section('Profile completion')).toHaveTextContent("doesn't measure your skills");
    expect(section('Profile completion')).toHaveTextContent(
      'Write a short bio (at least 50 characters) (to do)',
    );
  });

  it('shows empty states for an untouched profile', async () => {
    await openProfile({
      profile: makeProfile({
        headline: null,
        bio: null,
        location: null,
        education: null,
        links: { github: null, linkedin: null, portfolio: null },
      }),
    });
    expect(screen.getByText('No education added yet.')).toBeInTheDocument();
    expect(within(section('Basic info')).getAllByText('Not added').length).toBeGreaterThan(0);
    expect(await screen.findByText(/haven't claimed any skills yet/)).toBeInTheDocument();
  });

  it('shows loading, then an error with a working retry', async () => {
    let down = true;
    let answer;
    const held = new Promise((resolve) => (answer = resolve));
    const fake = installStudentBackend();
    // The first request waits, so the loading state can be observed reliably.
    fake.routes['GET /students/me/profile'] = async () => {
      await held;
      return down ? NETWORK_ERROR : ok(makeProfile());
    };
    renderApp('/student/profile');
    expect(await screen.findByText('Loading your profile…')).toBeInTheDocument();
    answer();
    expect(await screen.findByRole('alert')).toHaveTextContent(/can't reach proofwork/i);
    down = false;
    click('Try again');
    expect(await screen.findByRole('heading', { level: 1, name: /ada/i })).toBeInTheDocument();
  });

  it('is for students only', async () => {
    installFakeBackend(
      baseRoutes({ 'GET /auth/me': () => ok({ user: employer, profile: null, org: null }) }),
    );
    const { router } = renderApp('/student/profile');
    await waitFor(() => expect(router.state.location.pathname).toBe('/employer'));
    expect(screen.queryByRole('link', { name: 'Profile' })).toBeNull();
  });

  it('shows completion on the student home with a link to the profile', async () => {
    installStudentBackend();
    const { router } = renderApp('/student');
    expect(await screen.findByRole('progressbar')).toHaveAttribute('aria-valuenow', '60');
    fireEvent.click(screen.getByRole('link', { name: 'Complete your profile' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/student/profile'));
  });
});

describe('editing basic info', () => {
  it('sends only the changed fields and clears optional ones with null', async () => {
    const { fake } = await openProfile();
    click('Edit basic info');
    expect(screen.getByLabelText('Full name')).toHaveFocus();
    type('Headline (optional)', 'Graph enthusiast');
    type('Location (optional)', '   ');
    click('Save');
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(patches(fake)[0].body).toEqual({ headline: 'Graph enthusiast', location: null });
    expect(within(section('Basic info')).getByText('Graph enthusiast')).toBeInTheDocument();
    // Focus moves back in an effect, which can run just after "Saved" appears.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Edit basic info' })).toHaveFocus(),
    );
  });

  it('makes no request when nothing changed', async () => {
    const { fake } = await openProfile();
    click('Edit basic info');
    click('Save');
    expect(await screen.findByRole('button', { name: 'Edit basic info' })).toBeInTheDocument();
    expect(patches(fake)).toHaveLength(0);
  });

  it('validates on the client: name, location with digits, lengths', async () => {
    const { fake } = await openProfile();
    click('Edit basic info');
    type('Full name', 'A');
    type('Location (optional)', '12 Baker Street');
    type('Headline (optional)', 'x'.repeat(121));
    click('Save');
    expect(screen.getByText('Enter your full name.')).toBeInTheDocument();
    expect(screen.getByText(/city and\/or country only, e\.g/)).toBeInTheDocument();
    expect(screen.getByText('Use at most 120 characters.')).toBeInTheDocument();
    expect(screen.getByLabelText('Full name')).toHaveFocus();
    expect(patches(fake)).toHaveLength(0);
  });

  it('shows server validation errors on the right field and keeps the draft', async () => {
    await openProfile({
      routes: {
        'PATCH /students/me/profile': () =>
          fail(400, 'VALIDATION_ERROR', 'Request validation failed', [
            { path: 'headline', message: 'Server says no.' },
          ]),
      },
    });
    click('Edit basic info');
    type('Headline (optional)', 'Rejected headline');
    click('Save');
    expect(await screen.findByText('Server says no.')).toBeInTheDocument();
    expect(screen.getByLabelText('Headline (optional)')).toHaveValue('Rejected headline');
    expect(screen.getByLabelText('Headline (optional)')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Headline (optional)')).toHaveFocus();
  });

  it('shows other failures above the form without losing input', async () => {
    await openProfile({ routes: { 'PATCH /students/me/profile': () => NETWORK_ERROR } });
    click('Edit basic info');
    type('Headline (optional)', 'Offline edit');
    click('Save');
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save");
    expect(screen.getByLabelText('Headline (optional)')).toHaveValue('Offline edit');
  });

  it('updates the name in the header after saving', async () => {
    await openProfile();
    click('Edit basic info');
    type('Full name', 'Ada King');
    click('Save');
    await waitFor(() => expect(screen.getByTestId('signed-in-as')).toHaveTextContent('Ada King'));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Ada King');
  });
});

describe('protecting unsaved changes', () => {
  it('Cancel asks before discarding, and only when something changed', async () => {
    await openProfile();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    click('Edit basic info');
    click('Cancel');
    expect(confirm).not.toHaveBeenCalled();
    click('Edit basic info');
    type('Headline (optional)', 'Changed');
    click('Cancel');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Headline (optional)')).toHaveValue('Changed'); // kept
    confirm.mockReturnValue(true);
    click('Cancel');
    expect(screen.queryByLabelText('Headline (optional)')).toBeNull();
  });

  it('asks before leaving the page, and stays when declined', async () => {
    const { router } = await openProfile();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    click('Edit basic info');
    type('Headline (optional)', 'Not saved yet');
    fireEvent.click(screen.getByRole('link', { name: 'Security' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(router.state.location.pathname).toBe('/student/profile');
    expect(screen.getByLabelText('Headline (optional)')).toHaveValue('Not saved yet');
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('link', { name: 'Security' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/security'));
  });

  it('asks before signing out would discard changes', async () => {
    const { fake, router } = await openProfile({
      routes: { 'POST /auth/logout': () => noContent() },
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    click('Edit basic info');
    type('Headline (optional)', 'Not saved yet');
    click('Sign out');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(fake.count('POST /auth/logout')).toBe(0);
    expect(screen.getByLabelText('Headline (optional)')).toHaveValue('Not saved yet');
    confirm.mockReturnValue(true);
    click('Sign out');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(fake.count('POST /auth/logout')).toBe(1);
  });

  it('does not ask on sign-out when nothing is unsaved', async () => {
    const { router } = await openProfile({ routes: { 'POST /auth/logout': () => noContent() } });
    const confirm = vi.spyOn(window, 'confirm');
    click('Sign out');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(confirm).not.toHaveBeenCalled();
  });

  it('an ended session still redirects to sign-in, even mid-edit', async () => {
    const { router } = await openProfile();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    click('Edit basic info');
    type('Headline (optional)', 'Unsaved');
    act(() => sessionEvents.dispatchEvent(new Event('expired')));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(screen.getByText('Your session has ended')).toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled(); // a private page must not stay on screen
  });

  it('warns the browser before the tab closes only while there are changes', async () => {
    await openProfile();
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    click('Edit basic info');
    type('Headline (optional)', 'x');
    await waitFor(() => expect(leave()).toBe(true));
  });
});

describe('education and links', () => {
  it('replaces the education entry; clearing every field sends null', async () => {
    const { fake } = await openProfile();
    click('Edit education');
    type('Degree', 'B.Tech');
    type('Graduation year', '2028');
    click('Save');
    await screen.findByText('Saved');
    expect(patches(fake)[0].body).toEqual({
      education: {
        institution: 'Anna University',
        degree: 'B.Tech',
        fieldOfStudy: 'CSE',
        graduationYear: 2028,
      },
    });
    click('Edit education');
    for (const label of [
      'College or university',
      'Degree',
      'Field of study / department',
      'Graduation year',
    ])
      type(label, '');
    click('Save');
    await waitFor(() => expect(patches(fake)).toHaveLength(2));
    expect(patches(fake)[1].body).toEqual({ education: null });
  });

  it('shows a server error for a nested field', async () => {
    await openProfile({
      routes: {
        'PATCH /students/me/profile': () =>
          fail(400, 'VALIDATION_ERROR', 'x', [
            { path: 'education.graduationYear', message: 'Year rejected.' },
          ]),
      },
    });
    click('Edit education');
    type('Graduation year', '2029');
    click('Save');
    expect(await screen.findByText('Year rejected.')).toBeInTheDocument();
  });

  it('adds https:// for bare addresses, normalizes, and clears links with null', async () => {
    const { fake } = await openProfile();
    click('Edit links');
    type('GitHub', '');
    type('LinkedIn', 'www.linkedin.com/in/ada-l/');
    type('Portfolio', 'ada.dev');
    click('Save');
    await screen.findByText('Saved');
    expect(patches(fake)[0].body).toEqual({
      links: {
        github: null,
        linkedin: 'https://www.linkedin.com/in/ada-l',
        portfolio: 'https://ada.dev/',
      },
    });
  });

  it('rejects links that break the server rules, with the server wording', async () => {
    const { fake } = await openProfile();
    click('Edit links');
    type('GitHub', 'https://gitlab.com/ada');
    type('LinkedIn', 'https://in.linkedin.com/in/ada');
    type('Portfolio', 'javascript:alert(1)');
    click('Save');
    expect(screen.getByText(/Use your GitHub profile URL/)).toBeInTheDocument();
    expect(screen.getByText(/Use your LinkedIn profile URL/)).toBeInTheDocument();
    expect(screen.getByText(/full https:\/\/ address/)).toBeInTheDocument();
    expect(patches(fake)).toHaveLength(0);
  });
});

describe('concurrent saves', () => {
  it('are sent one at a time, so a slow earlier response cannot overwrite a newer one', async () => {
    let release;
    const order = [];
    let current = makeProfile();
    await openProfile({
      routes: {
        'PATCH /students/me/profile': async (call) => {
          order.push(Object.keys(call.body)[0]);
          current = { ...current, ...call.body };
          const snapshot = current;
          if (order.length === 1) await new Promise((r) => (release = r));
          return ok(snapshot);
        },
      },
    });
    click('Edit basic info');
    type('Headline (optional)', 'First save');
    click('Edit education');
    type('Degree', 'Second save');
    const buttons = screen.getAllByRole('button', { name: 'Save' });
    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[1]);
    await waitFor(() => expect(order).toEqual(['headline'])); // the second waits
    release();
    await waitFor(() => expect(order).toEqual(['headline', 'education']));
    expect(await within(section('Education')).findByText('Second save')).toBeInTheDocument();
    expect(within(section('Basic info')).getByText('First save')).toBeInTheDocument();
  });
});
