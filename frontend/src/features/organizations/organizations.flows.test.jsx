import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { NETWORK_ERROR, employer, fail, ok, student } from '../../test/fakeBackend.js';
import { installStudentBackend } from '../../test/studentBackend.js';
import {
  installOrganizationBackend,
  makeOrg,
  memberOf,
  recruiter,
} from '../../test/organizationBackend.js';

afterEach(() => vi.restoreAllMocks());

const type = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const button = (name) => screen.queryByRole('button', { name });
const section = (name) => screen.getByRole('region', { name });
const sent = (fake, method, path) =>
  fake.calls.filter((c) => c.method === method && c.path === path);
const confirming = (answer = true) => vi.spyOn(window, 'confirm').mockReturnValue(answer);

const ORG = '/organizations/o1';
const bothMembers = [memberOf(employer, 'OWNER'), memberOf(recruiter, 'RECRUITER')];
const twoOwners = [memberOf(employer, 'OWNER'), memberOf(recruiter, 'OWNER')];

async function open(path, options) {
  const fake = installOrganizationBackend(options);
  const utils = renderApp(path);
  return { fake, ...utils };
}

async function openMembers(options) {
  const result = await open('/employer/organization/members', options);
  await screen.findByRole('heading', { name: 'Members' });
  await screen.findByText('(you)');
  return result;
}

// ---------------------------------------------------------------------------
// /employer
// ---------------------------------------------------------------------------

describe('creating an organization', () => {
  const openForm = async (options) => {
    const result = await open('/employer', { organization: null, ...options });
    await screen.findByRole('form', { name: 'Create your organization' });
    return result;
  };

  it('checks the form before sending anything', async () => {
    const { fake } = await openForm();
    click('Send for review');
    expect(screen.getByLabelText('Organization name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Enter the organization name.')).toBeInTheDocument();
    expect(screen.getByLabelText('Organization name')).toHaveFocus();

    type('Organization name', 'Acme Labs');
    type('Website (optional)', 'http://acme.example');
    click('Send for review');
    expect(screen.getByText('Use a full https:// address on a public domain')).toBeInTheDocument();
    expect(sent(fake, 'POST', '/organizations')).toHaveLength(0);
  });

  it('promises no decision email while email can’t be delivered', async () => {
    const { fake } = await openForm();
    const create = fake.routes['POST /organizations'];
    fake.routes['POST /organizations'] = async (call) => ({
      ...(await create(call)),
      headers: { 'x-email-delivery': 'unavailable' },
    });
    type('Organization name', 'Acme Labs');
    click('Send for review');
    expect(await screen.findByText(/check this page for the decision/)).toBeInTheDocument();
    expect(screen.queryByText(/We'll email the owners/)).toBeNull();
  });

  it('sends only what was filled in, then shows it waiting for review', async () => {
    const { fake } = await openForm();
    type('Organization name', '  Acme Labs  ');
    type('Website (optional)', 'acme.example');
    click('Send for review');

    expect(await screen.findByText('Sent for review')).toBeInTheDocument();
    expect(sent(fake, 'POST', '/organizations')[0].body).toEqual({
      name: 'Acme Labs',
      website: 'https://acme.example/',
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Acme Labs' })).toBeInTheDocument();
    expect(screen.getByText('Waiting for review', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Organization' })).toBeInTheDocument();
  });

  it('shows the server’s field errors beside the fields', async () => {
    const { fake } = await openForm();
    fake.routes['POST /organizations'] = () =>
      fail(400, 'VALIDATION_ERROR', 'Request validation failed', [
        { path: 'name', message: 'Name refused by the server.' },
      ]);
    type('Organization name', 'Acme');
    click('Send for review');
    expect(await screen.findByText('Name refused by the server.')).toBeInTheDocument();
  });

  it('explains the hourly limit', async () => {
    const { fake } = await openForm();
    fake.routes['POST /organizations'] = () => fail(429, 'RATE_LIMITED');
    type('Organization name', 'Acme');
    click('Send for review');
    expect(await screen.findByRole('alert')).toHaveTextContent('5 times an hour');
    expect(screen.getByLabelText('Organization name')).toHaveValue('Acme'); // kept
  });

  it('shows the organization if one turns out to exist already', async () => {
    const { fake } = await openForm();
    fake.routes['POST /organizations'] = () => {
      fake.state.membership = { organization: makeOrg(), role: 'RECRUITER' };
      return fail(409, 'ALREADY_MEMBER', 'You already belong to an organization.');
    };
    type('Organization name', 'Acme');
    click('Send for review');
    expect(await screen.findByRole('heading', { level: 1, name: 'Acme Labs' })).toBeInTheDocument();
  });

  it('asks before leaving with an unsent form', async () => {
    const { router } = await openForm();
    const confirm = confirming(false);
    type('Organization name', 'Half typed');
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Account' })).getByRole('link', {
        name: 'Security',
      }),
    );
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(router.state.location.pathname).toBe('/employer');
    expect(screen.getByLabelText('Organization name')).toHaveValue('Half typed');
  });

  it('asks for a verified email instead of showing the form', async () => {
    await open('/employer', {
      organization: null,
      user: { ...employer, emailVerified: false },
    });
    expect(
      await screen.findByRole('region', { name: 'Verify your email first' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Create your organization' })).toBeNull();
    expect(screen.getByText(/create or join an organization\./)).toBeInTheDocument();
  });

  it('shows loading, then an error with a working retry', async () => {
    let answer;
    let down = true;
    const held = new Promise((resolve) => (answer = resolve));
    const { fake } = await open('/employer');
    fake.routes['GET /organizations/me'] = async () => {
      await held;
      return down ? NETWORK_ERROR : ok(null);
    };
    expect(await screen.findByText('Loading your organization…')).toBeInTheDocument();
    answer();
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your organization");
    down = false;
    click('Try again');
    expect(await screen.findByRole('form', { name: 'Create your organization' })).toBeVisible();
  });
});

describe('organization status on the overview', () => {
  it('rejected: shows the reason, and the owner sends it again', async () => {
    const { fake } = await open('/employer', {
      organization: makeOrg({ status: 'REJECTED', reviewNote: 'Add a description.' }),
    });
    expect(await screen.findByText("Your organization wasn't approved")).toBeInTheDocument();
    expect(screen.getByText('Add a description.')).toBeInTheDocument();

    click('Send for review again');
    expect(await screen.findByText('Sent for review')).toBeInTheDocument();
    expect(sent(fake, 'POST', `${ORG}/resubmit`)).toHaveLength(1);
    expect(screen.queryByText('Add a description.')).toBeNull();
  });

  it('rejected: a recruiter sees the reason but cannot resubmit', async () => {
    await open('/employer', {
      user: recruiter,
      role: 'RECRUITER',
      organization: makeOrg({ status: 'REJECTED', reviewNote: 'Add a description.' }),
    });
    expect(await screen.findByText('Add a description.')).toBeInTheDocument();
    expect(button('Send for review again')).toBeNull();
  });

  it('rejected: a refused resubmission explains why and re-reads the status', async () => {
    const { fake } = await open('/employer', {
      organization: makeOrg({ status: 'REJECTED' }),
    });
    await screen.findByRole('button', { name: 'Send for review again' });
    fake.routes[`POST ${ORG}/resubmit`] = () => {
      fake.state.membership.organization.status = 'PENDING';
      fake.state.membership = { ...fake.state.membership };
      return fail(409, 'CONFLICT', 'Only a rejected organization can be sent for review again.');
    };
    click('Send for review again');
    await waitFor(() => expect(button('Send for review again')).toBeNull());
    expect(screen.getByRole('button', { name: 'Check status' })).toBeInTheDocument();
  });

  it('pending: can be checked again', async () => {
    const { fake } = await open('/employer', { organization: makeOrg({ status: 'PENDING' }) });
    await screen.findByRole('button', { name: 'Check status' });
    fake.state.membership = { organization: makeOrg(), role: 'OWNER' };
    click('Check status');
    expect(
      await screen.findByRole('region', { name: 'Your organization is approved' }),
    ).toBeInTheDocument();
  });

  it('suspended: says what is still possible', async () => {
    await open('/employer', {
      organization: makeOrg({ status: 'SUSPENDED', reviewNote: 'Reported.' }),
    });
    expect(await screen.findByText('This organization is suspended')).toBeInTheDocument();
    expect(screen.getByText('Reported.')).toBeInTheDocument();
    expect(screen.getByText(/can still remove members/)).toBeInTheDocument();
  });

  it('approved: offers candidate discovery', async () => {
    await open('/employer');
    expect(
      await screen.findByRole('link', { name: 'Find candidates by their evidence' }),
    ).toHaveAttribute('href', '/employer/candidates');
  });

  it('re-reads the status when moving between pages', async () => {
    const { fake } = await open('/employer', { organization: makeOrg({ status: 'PENDING' }) });
    await screen.findByRole('button', { name: 'Check status' });
    fake.state.membership = { organization: makeOrg(), role: 'OWNER' };
    const tabs = screen.getByRole('navigation', { name: 'Organization' });
    fireEvent.click(within(tabs).getByRole('link', { name: 'Members' }));
    expect(await screen.findByRole('form', { name: 'Invite someone' })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// /employer/organization
// ---------------------------------------------------------------------------

describe('organization details', () => {
  const openDetails = async (options) => {
    const result = await open('/employer/organization', options);
    await screen.findByRole('region', { name: 'Organization details' });
    return result;
  };
  const edit = () => click('Edit organization details');

  it('shows the details, with the website opening safely', async () => {
    await openDetails();
    const link = screen.getByRole('link', { name: /acme\.example/ });
    expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
    expect(screen.getByText('We hire carefully.')).toBeInTheDocument();
  });

  it.each(['PENDING', 'REJECTED'])(
    'while %s the owner can change everything, sending only changes',
    async (status) => {
      const { fake } = await openDetails({ organization: makeOrg({ status }) });
      edit();
      type('Organization name', 'Acme Research');
      type(/^Description/, '');
      click('Save');
      await waitFor(() => expect(sent(fake, 'PATCH', ORG)).toHaveLength(1));
      expect(sent(fake, 'PATCH', ORG)[0].body).toEqual({
        name: 'Acme Research',
        description: null,
      });
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Acme Research' }),
      ).toBeInTheDocument();
    },
  );

  it('after approval only the description can be edited', async () => {
    const { fake } = await openDetails();
    expect(screen.getByText(/name and website are locked/)).toBeInTheDocument();
    edit();
    expect(screen.queryByLabelText('Organization name')).toBeNull();
    expect(screen.queryByLabelText('Website (optional)')).toBeNull();
    type(/^Description/, 'Now hiring.');
    click('Save');
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(screen.getByText('Now hiring.')).toBeInTheDocument();
    expect(sent(fake, 'PATCH', ORG)[0].body).toEqual({ description: 'Now hiring.' });
  });

  it('checks the fields before saving', async () => {
    const { fake } = await openDetails({ organization: makeOrg({ status: 'PENDING' }) });
    edit();
    type('Organization name', 'A');
    click('Save');
    expect(screen.getByText('Enter the organization name.')).toBeInTheDocument();
    expect(sent(fake, 'PATCH', ORG)).toHaveLength(0);
  });

  it('a suspended organization is read-only', async () => {
    await openDetails({ organization: makeOrg({ status: 'SUSPENDED' }) });
    expect(button('Edit organization details')).toBeNull();
    expect(screen.getByText("A suspended organization can't be edited.")).toBeInTheDocument();
  });

  it('a recruiter can only read', async () => {
    await openDetails({ user: recruiter, role: 'RECRUITER' });
    expect(button('Edit organization details')).toBeNull();
    expect(screen.getByText('Only owners can edit these details.')).toBeInTheDocument();
  });

  it('shows a refusal and re-reads the status that caused it', async () => {
    const { fake } = await openDetails({ organization: makeOrg({ status: 'PENDING' }) });
    fake.routes[`PATCH ${ORG}`] = () => {
      fake.state.membership = { organization: makeOrg(), role: 'OWNER' };
      return fail(409, 'ORG_FIELDS_LOCKED', 'The name and website are locked after approval.');
    };
    edit();
    type('Organization name', 'Too late');
    click('Save');
    expect(await screen.findByRole('alert')).toHaveTextContent('locked after approval');
    await waitFor(() => expect(screen.queryByLabelText('Organization name')).toBeNull());
  });

  it('asks before leaving with unsaved edits', async () => {
    const { router } = await openDetails();
    const confirm = confirming(false);
    edit();
    type(/^Description/, 'Unsaved');
    const tabs = screen.getByRole('navigation', { name: 'Organization' });
    fireEvent.click(within(tabs).getByRole('link', { name: 'Members' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(router.state.location.pathname).toBe('/employer/organization');
  });

  it('sends an employer without an organization to the overview', async () => {
    const { router } = await open('/employer/organization', { organization: null });
    expect(await screen.findByText("You don't belong to an organization")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/employer');
  });
});

describe('leaving', () => {
  const openDetails = async (options) => {
    const result = await open('/employer/organization', options);
    await screen.findByRole('region', { name: 'Leave organization' });
    return result;
  };

  it('a recruiter leaves after confirming, and is told', async () => {
    const { fake, router } = await openDetails({
      user: recruiter,
      role: 'RECRUITER',
      members: bothMembers,
    });
    const confirm = confirming(false);
    await screen.findByRole('button', { name: 'Leave organization' });
    click('Leave organization');
    expect(sent(fake, 'DELETE', `${ORG}/members/u3`)).toHaveLength(0);

    confirm.mockReturnValue(true);
    click('Leave organization');
    expect(await screen.findByText("You've left the organization")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/employer');
    expect(sent(fake, 'DELETE', `${ORG}/members/u3`)).toHaveLength(1);
    expect(await screen.findByRole('form', { name: 'Create your organization' })).toBeVisible();
  });

  it('the only owner is told what to do instead of being offered the button', async () => {
    await openDetails({ members: bothMembers });
    expect(await screen.findByText(/You're the only owner/)).toBeInTheDocument();
    expect(button('Leave organization')).toBeNull();
    expect(
      within(section('Leave organization')).getByRole('link', { name: 'Members page' }),
    ).toHaveAttribute('href', '/employer/organization/members');
  });

  it('the only member is pointed to account deletion', async () => {
    await openDetails();
    expect(await screen.findByText(/You're the only member/)).toBeInTheDocument();
    expect(button('Leave organization')).toBeNull();
  });

  it('the only owner of an organization under review is told to remove others', async () => {
    await openDetails({ members: bothMembers, organization: makeOrg({ status: 'SUSPENDED' }) });
    expect(
      await screen.findByText(/first remove the other members/, { exact: false }),
    ).toBeInTheDocument();
  });

  it('one of two owners can leave', async () => {
    await openDetails({ members: twoOwners });
    expect(await screen.findByRole('button', { name: 'Leave organization' })).toBeEnabled();
  });
});

// ---------------------------------------------------------------------------
// /employer/organization/members
// ---------------------------------------------------------------------------

describe('members', () => {
  it('an owner sees everyone, with controls only for other people', async () => {
    await openMembers({ members: bothMembers });
    expect(screen.getByText('rex@example.com')).toBeInTheDocument();
    expect(button('Make owner: Rex Recruiter')).toBeInTheDocument();
    expect(button('Remove Rex Recruiter')).toBeInTheDocument();
    expect(button('Remove Grace Hopper')).toBeNull();
    expect(button('Step down to recruiter')).toBeNull(); // the only owner
  });

  it('a recruiter can only read, and never asks for invitations', async () => {
    const { fake } = await openMembers({
      user: recruiter,
      role: 'RECRUITER',
      members: bothMembers,
    });
    expect(screen.getByText('Only owners can manage members and invitations.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Make|Remove|Step down/ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Invitations' })).toBeNull();
    expect(sent(fake, 'GET', `${ORG}/invites`)).toHaveLength(0);
  });

  it('changes a role after confirming', async () => {
    const { fake } = await openMembers({ members: bothMembers });
    confirming();
    click('Make owner: Rex Recruiter');
    expect(await screen.findByText('Rex Recruiter is now an owner.')).toBeInTheDocument();
    expect(sent(fake, 'PATCH', `${ORG}/members/u3`)[0].body).toEqual({ role: 'OWNER' });
    expect(await screen.findByRole('button', { name: 'Step down to recruiter' })).toBeEnabled();
  });

  it('stepping down removes the owner controls', async () => {
    await openMembers({ members: twoOwners });
    confirming();
    click('Step down to recruiter');
    expect(await screen.findByText("You're now a recruiter.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Invitations' })).toBeNull());
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
  });

  it('removes a member only after confirming, and reloads invitations', async () => {
    const { fake } = await openMembers({ members: bothMembers });
    await screen.findByText('No pending invitations.');
    const confirm = confirming(false);
    click('Remove Rex Recruiter');
    expect(confirm.mock.calls[0][0]).toMatch(/Remove Rex Recruiter from Acme Labs/);
    expect(sent(fake, 'DELETE', `${ORG}/members/u3`)).toHaveLength(0);

    confirm.mockReturnValue(true);
    const before = sent(fake, 'GET', `${ORG}/invites`).length;
    click('Remove Rex Recruiter');
    expect(await screen.findByText('Rex Recruiter was removed.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('rex@example.com')).toBeNull());
    await waitFor(() => expect(sent(fake, 'GET', `${ORG}/invites`).length).toBeGreaterThan(before));
  });

  it.each(['PENDING', 'REJECTED', 'SUSPENDED'])(
    'while %s: removal and cancelling only, with an explanation',
    async (status) => {
      const { fake } = await openMembers({
        organization: makeOrg({ status }),
        members: bothMembers,
        invites: [{ id: 'i1', email: 'old@example.com', role: 'RECRUITER' }],
      });
      await screen.findByText('old@example.com');
      expect(button('Make owner: Rex Recruiter')).toBeNull();
      expect(screen.queryByRole('form', { name: 'Invite someone' })).toBeNull();
      expect(button('Resend the invitation to old@example.com')).toBeNull();
      expect(button('Cancel the invitation to old@example.com')).toBeInTheDocument();
      expect(screen.getByText(/You can still remove members\./)).toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Invitations' })).toHaveTextContent(
        status === 'SUSPENDED' ? 'while the organization is suspended' : 'once the organization',
      );

      confirming();
      click('Remove Rex Recruiter');
      expect(await screen.findByText('Rex Recruiter was removed.')).toBeInTheDocument();
      expect(sent(fake, 'DELETE', `${ORG}/members/u3`)).toHaveLength(1);
    },
  );

  it('shows the server’s refusal', async () => {
    const { fake } = await openMembers({ members: twoOwners });
    fake.routes[`PATCH ${ORG}/members/u2`] = () =>
      fail(409, 'LAST_OWNER', 'Make another member an owner first.');
    confirming();
    click('Step down to recruiter');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Make another member an owner first.',
    );
  });

  it('losing ownership mid-way takes the owner controls away', async () => {
    const { fake } = await openMembers({ members: twoOwners });
    fake.routes[`DELETE ${ORG}/members/u3`] = () => {
      fake.state.membership = { organization: makeOrg(), role: 'RECRUITER' };
      return fail(403, 'FORBIDDEN', 'You do not have permission to do this');
    };
    confirming();
    click('Remove Rex Recruiter');
    expect(await screen.findByRole('alert')).toHaveTextContent('do not have permission');
    await waitFor(() => expect(button('Remove Rex Recruiter')).toBeNull());
    expect(screen.getByText('Your role: Recruiter')).toBeInTheDocument();
  });

  it('being removed meanwhile sends you to the overview', async () => {
    const { fake, router } = await openMembers({ members: bothMembers });
    fake.routes[`DELETE ${ORG}/members/u3`] = () => {
      fake.state.membership = null;
      return fail(404, 'NOT_FOUND', 'Organization not found.');
    };
    confirming();
    click('Remove Rex Recruiter');
    expect(await screen.findByText("You don't belong to an organization")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/employer');
  });

  it('a member removed elsewhere is told when they next open the overview', async () => {
    const { fake } = await openMembers({
      user: recruiter,
      role: 'RECRUITER',
      members: bothMembers,
    });
    fake.state.membership = null;
    const tabs = screen.getByRole('navigation', { name: 'Organization' });
    fireEvent.click(within(tabs).getByRole('link', { name: 'Overview' }));
    expect(await screen.findByText("You don't belong to an organization")).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Organization' })).toBeNull();
  });

  it('shows an error with retry when members cannot be loaded', async () => {
    const { fake } = await open('/employer/organization/members', {
      routes: { [`GET ${ORG}/members`]: () => NETWORK_ERROR },
    });
    expect(await screen.findByText("Couldn't load members")).toBeInTheDocument();
    fake.routes[`GET ${ORG}/members`] = () => ok(bothMembers);
    click('Try again');
    expect(await screen.findByText('rex@example.com')).toBeInTheDocument();
  });
});

describe('invitations', () => {
  const pending = [{ id: 'i1', email: 'pat@example.com', role: 'OWNER' }];
  const send = (email, role) => {
    type('Email address', email);
    if (role) type('Role', role);
    click('Send invitation');
  };
  const ready = async (options) => {
    const result = await openMembers(options);
    await screen.findByRole('form', { name: 'Invite someone' });
    await waitFor(() => expect(screen.queryByText('Loading invitations…')).toBeNull());
    return result;
  };

  it('shows an empty state, and says when you are alone', async () => {
    await ready();
    expect(screen.getByText('No pending invitations.')).toBeInTheDocument();
    expect(screen.getByText(/You're the only member\. Invite/)).toBeInTheDocument();
  });

  it('sends an invitation and clears the form', async () => {
    const { fake } = await ready();
    send('  New.Person@Example.com ', 'OWNER');
    expect(
      await screen.findByText(/Invitation sent to new\.person@example\.com/),
    ).toBeInTheDocument();
    expect(sent(fake, 'POST', `${ORG}/invites`)[0].body).toEqual({
      email: 'new.person@example.com',
      role: 'OWNER',
    });
    expect(screen.getByLabelText('Email address')).toHaveValue('');
    const list = await screen.findByRole('list', { name: 'Pending invitations' });
    expect(list).toHaveTextContent('new.person@example.com');
    expect(list).toHaveTextContent('Owner');
  });

  it('checks the address before sending', async () => {
    const { fake } = await ready();
    send('not-an-address');
    expect(screen.getByText('Enter a valid email address.')).toBeInTheDocument();
    expect(sent(fake, 'POST', `${ORG}/invites`)).toHaveLength(0);
  });

  it.each([
    [409, 'ALREADY_MEMBER', /already a member of your organization/],
    [409, 'INVITE_EXISTS', /already has a pending invitation/],
    [503, 'SERVICE_UNAVAILABLE', /couldn't be sent/],
    [429, 'RATE_LIMITED', /20 invitations a day/],
  ])('explains %i %s and keeps the address', async (status, code, message) => {
    const { fake } = await ready();
    fake.routes[`POST ${ORG}/invites`] = () => fail(status, code);
    send('pat@example.com');
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByLabelText('Email address')).toHaveValue('pat@example.com');
  });

  it('cancels an invitation after confirming', async () => {
    const { fake } = await ready({ invites: pending });
    const confirm = confirming(false);
    click('Cancel the invitation to pat@example.com');
    expect(sent(fake, 'DELETE', `${ORG}/invites/i1`)).toHaveLength(0);
    confirm.mockReturnValue(true);
    click('Cancel the invitation to pat@example.com');
    expect(await screen.findByText(/was cancelled/)).toBeInTheDocument();
    expect(await screen.findByText('No pending invitations.')).toBeInTheDocument();
  });

  it('says so when the invitation was already used', async () => {
    const { fake } = await ready({ invites: pending });
    fake.routes[`DELETE ${ORG}/invites/i1`] = () => {
      fake.state.invites = [];
      return fail(404, 'NOT_FOUND', 'Invitation not found.');
    };
    confirming();
    click('Cancel the invitation to pat@example.com');
    expect(await screen.findByText('That invitation is no longer pending.')).toBeInTheDocument();
    expect(await screen.findByText('No pending invitations.')).toBeInTheDocument();
  });

  it('resends by cancelling the old invitation, then creating a new one', async () => {
    const { fake } = await ready({ invites: pending });
    confirming();
    click('Resend the invitation to pat@example.com');
    expect(
      await screen.findByText('A new invitation was sent to pat@example.com.'),
    ).toBeInTheDocument();
    const writes = fake.calls
      .filter((c) => c.method !== 'GET')
      .map((c) => [c.method, c.path, c.body]);
    expect(writes).toEqual([
      ['DELETE', `${ORG}/invites/i1`, undefined],
      ['POST', `${ORG}/invites`, { email: 'pat@example.com', role: 'OWNER' }],
    ]);
  });

  it('if the new one cannot be sent, says the old one is gone and refills the form', async () => {
    const { fake } = await ready({ invites: pending });
    fake.routes[`POST ${ORG}/invites`] = () => fail(503, 'SERVICE_UNAVAILABLE');
    confirming();
    click('Resend the invitation to pat@example.com');
    expect(await screen.findByText(/earlier invitation was cancelled/)).toBeInTheDocument();
    expect(screen.getByLabelText('Email address')).toHaveValue('pat@example.com');
    expect(screen.getByLabelText('Role')).toHaveValue('OWNER');
  });

  it('a failed cancel during resend creates nothing', async () => {
    const { fake } = await ready({ invites: pending });
    fake.routes[`DELETE ${ORG}/invites/i1`] = () => fail(404, 'NOT_FOUND');
    confirming();
    click('Resend the invitation to pat@example.com');
    expect(await screen.findByText('That invitation is no longer pending.')).toBeInTheDocument();
    expect(sent(fake, 'POST', `${ORG}/invites`)).toHaveLength(0);
  });

  it('an approval lost meanwhile hides the form', async () => {
    const { fake } = await ready();
    fake.routes[`POST ${ORG}/invites`] = () => {
      fake.state.membership = {
        organization: makeOrg({ status: 'SUSPENDED' }),
        role: 'OWNER',
      };
      return fail(403, 'ORG_NOT_ACTIVE', 'You need an approved organization to do this.');
    };
    send('pat@example.com');
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Invite someone' })).toBeNull());
  });

  it('asks before leaving with an unsent address', async () => {
    const { router } = await ready();
    const confirm = confirming(false);
    type('Email address', 'unsent@example.com');
    const tabs = screen.getByRole('navigation', { name: 'Organization' });
    fireEvent.click(within(tabs).getByRole('link', { name: 'Overview' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(router.state.location.pathname).toBe('/employer/organization/members');
  });
});

// ---------------------------------------------------------------------------
// Access, navigation and account deletion
// ---------------------------------------------------------------------------

describe('access and navigation', () => {
  it.each(['/employer', '/employer/organization', '/employer/organization/members'])(
    'a student visiting %s is sent to their own home',
    async (path) => {
      const fake = installStudentBackend({ user: student });
      const { router } = renderApp(path);
      await waitFor(() => expect(router.state.location.pathname).toBe('/student'));
      expect(fake.calls.filter((c) => c.path.startsWith('/organizations'))).toEqual([]);
    },
  );

  it('gives employers a header link with an accessible name', async () => {
    await open('/employer');
    const nav = await screen.findByRole('navigation', { name: 'Account' });
    const link = within(nav).getByRole('link', { name: 'Organization' });
    expect(link).toHaveAttribute('href', '/employer/organization');
    expect(link.querySelector('.hidden')).toBeNull();
  });
});

describe('deleting an account as the only owner', () => {
  it('explains what to do and links to the members page', async () => {
    await open('/settings/security', {
      members: bothMembers,
      routes: {
        'DELETE /users/me': () =>
          fail(409, 'LAST_OWNER', 'You are the only owner of an organization.'),
      },
    });
    await screen.findByRole('heading', { name: 'Account security' });
    expect(section('Delete account')).toHaveTextContent('removes you from your organization');
    type('Type "DELETE" to confirm', 'DELETE');
    type('Your password', 'correct horse battery staple');
    click('Permanently delete my account');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You are the only owner of an organization.');
    expect(within(alert).getByRole('link', { name: 'Go to members' })).toHaveAttribute(
      'href',
      '/employer/organization/members',
    );
  });
});
