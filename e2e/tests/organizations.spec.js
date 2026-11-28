/**
 * Phase 5 journeys against the real stack: organization review, invitations,
 * membership and account deletion.
 */
import { expect, test } from '@playwright/test';
import {
  PASSWORD,
  createAdmin,
  emailLink,
  emailWithSubject,
  registerAndVerify,
  resetRateLimits,
  signIn,
  uniqueEmail,
  withDatabase,
} from './helpers.js';

// The last test checks what the earlier ones exercised, so the file runs in order.
test.describe.configure({ mode: 'serial' });
test.beforeEach(resetRateLimits);

/** Every API call that succeeded in these journeys, with ids replaced by ":id". */
const succeeded = new Set();

/** A separate browser (its own cookies) that accepts confirmation dialogs. */
async function newPerson(browser) {
  const context = await browser.newContext();
  context.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith('/api/') && response.status() < 300) {
      succeeded.add(`${response.request().method()} ${pathname.replace(/[a-f0-9]{24}/g, ':id')}`);
    }
  });
  const page = await context.newPage();
  page.on('dialog', (dialog) => dialog.accept());
  return page;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const tab = (page, name) =>
  page.getByRole('navigation', { name: 'Organization' }).getByRole('link', { name });
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const tokenOf = (link) => link.split('#token=')[1];

async function signedInAdmin(browser) {
  const email = uniqueEmail('admin');
  createAdmin(email);
  const page = await newPerson(browser);
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(/\/admin$/);
  return page;
}

async function signedInEmployer(browser, name, tag = 'employer') {
  const page = await newPerson(browser);
  const email = uniqueEmail(tag);
  await registerAndVerify(page, { email, role: 'Employer', name });
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(/\/employer$/);
  return { page, email, name };
}

/** Send a request as the signed-in person, bypassing the interface. */
async function api(page, method, path, data) {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((c) => c.name === 'pw_csrf')?.value;
  return page.request.fetch(path, {
    method,
    data,
    headers: { 'X-CSRF-Token': csrf ?? '' },
  });
}

const myOrganizationId = async (page) =>
  (await (await page.request.get('/api/organizations/me')).json()).data.organization.id;

async function createOrganization(person, name, website = 'acme.example') {
  const { page } = person;
  await page.getByLabel('Organization name').fill(name);
  await page.getByLabel('Website (optional)').fill(website);
  await button(page, 'Send for review').click();
  await expect(page.getByText('Sent for review')).toBeVisible();
  return myOrganizationId(page);
}

async function openReview(admin, name, status = 'PENDING') {
  await admin.goto(`/admin/organizations?status=${status}`);
  await admin.getByRole('link', { name }).click();
  await expect(heading(admin, name)).toBeVisible();
}

async function approve(admin, name) {
  await openReview(admin, name);
  await button(admin, 'Approve').click();
  await expect(admin.getByText(`${name} was approved.`)).toBeVisible();
}

async function approvedOrganization(browser, name) {
  const admin = await signedInAdmin(browser);
  const owner = await signedInEmployer(browser, 'Grace Hopper', 'owner');
  const orgId = await createOrganization(owner, name);
  await approve(admin, name);
  await owner.page.reload();
  await expect(owner.page.getByText('Approved', { exact: true })).toBeVisible();
  return { admin, owner, orgId };
}

async function invite(owner, email, role = 'Recruiter') {
  const { page } = owner;
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Role').selectOption({ label: role });
  await button(page, 'Send invitation').click();
  await expect(page.getByText(`Invitation sent to ${email}.`, { exact: false })).toBeVisible();
}

/** Open an invitation link the way an email client does: a fresh page load. */
async function openInvite(page, link) {
  await page.goto('about:blank');
  await page.goto(link);
}

async function expectUnusable(page, link) {
  await openInvite(page, link);
  await expect(page.getByRole('heading', { name: "This invitation can't be used" })).toBeVisible();
}

async function deleteAccount(page) {
  await page.goto('/settings/security');
  await page.getByLabel('Type "DELETE" to confirm').fill('DELETE');
  await page.getByLabel('Your password').fill(PASSWORD);
  await button(page, 'Permanently delete my account').click();
}

test('review lifecycle: reject, resubmit, approve what was seen, suspend, reactivate', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const admin = await signedInAdmin(browser);
  const owner = await signedInEmployer(browser, 'Grace Hopper', 'owner');
  const { page } = owner;

  // The form checks the address before anything is sent.
  await page.getByLabel('Organization name').fill('Lifecycle Labs');
  await page.getByLabel('Website (optional)').fill('http://insecure.example');
  await button(page, 'Send for review').click();
  await expect(page.getByText('Use a full https:// address on a public domain')).toBeVisible();
  const orgId = await createOrganization(owner, 'Lifecycle Labs');
  await tab(page, 'Members').click();
  await expect(
    page.getByText('New invitations can be sent once the organization is approved.'),
  ).toBeVisible();

  // Rejected, with a reason the owner sees.
  await openReview(admin, 'Lifecycle Labs');
  await admin.getByLabel('Reason for not approving').fill('Please describe what you build.');
  await button(admin, 'Reject').click();
  await expect(admin.getByText('Lifecycle Labs was not approved.')).toBeVisible();
  await emailWithSubject(owner.email, 'needs changes');
  await tab(page, 'Overview').click();
  await expect(page.getByText('Please describe what you build.')).toBeVisible();

  // Edited and sent again.
  await tab(page, 'Details').click();
  await button(page, 'Edit organization details').click();
  await page.getByLabel(/^Description/).fill('We build compilers.');
  await button(page, 'Save').click();
  await expect(page.getByText('We build compilers.')).toBeVisible();
  await button(page, 'Send for review again').click();
  await expect(button(page, 'Check status')).toBeVisible();

  // The name changes while the admin is looking: that version can't be approved.
  await openReview(admin, 'Lifecycle Labs');
  await button(page, 'Edit organization details').click();
  await page.getByLabel('Organization name').fill('Lifecycle Research');
  await button(page, 'Save').click();
  await expect(heading(page, 'Lifecycle Research')).toBeVisible();
  await button(admin, 'Approve').click();
  await expect(admin.getByText('changed after you opened it', { exact: false })).toBeVisible();
  await expect(heading(admin, 'Lifecycle Research')).toBeVisible();
  await button(admin, 'Approve').click();
  await expect(admin.getByText('Lifecycle Research was approved.')).toBeVisible();
  await emailWithSubject(owner.email, 'has been approved');

  // Approved: name and website are locked, in the page and on the server.
  await page.reload();
  await button(page, 'Edit organization details').click();
  await expect(page.getByLabel('Organization name')).toHaveCount(0);
  await page.getByLabel(/^Description/).fill('We build compilers and tools.');
  await button(page, 'Save').click();
  await expect(page.getByText('We build compilers and tools.')).toBeVisible();
  const locked = await api(page, 'PATCH', `/api/organizations/${orgId}`, { name: 'Other' });
  expect(locked.status()).toBe(409);
  expect((await locked.json()).error.code).toBe('ORG_FIELDS_LOCKED');
  // An employer can't review, not even their own organization.
  const self = await api(page, 'POST', `/api/admin/organizations/${orgId}/suspend`, {
    reason: 'x',
  });
  expect(self.status()).toBe(403);

  // Suspended: read-only, with the reason. Then back.
  await admin.getByLabel('Reason for suspending').fill('Checking a complaint.');
  await button(admin, 'Suspend').click();
  await expect(admin.getByText('Lifecycle Research was suspended.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('This organization is suspended')).toBeVisible();
  await expect(page.getByText('Checking a complaint.')).toBeVisible();
  await expect(button(page, 'Edit organization details')).toHaveCount(0);
  await button(admin, 'Reactivate').click();
  await expect(admin.getByText('Lifecycle Research was reactivated.')).toBeVisible();
  await page.reload();
  await expect(button(page, 'Edit organization details')).toBeVisible();
  await expect(admin.getByRole('region', { name: 'History' })).toContainText('Reactivated');

  // The review queue pages through with the server's cursor.
  await withDatabase((db) =>
    db.collection('organizations').insertMany(
      Array.from({ length: 21 }, (_, i) => ({
        name: `Queued ${String(i + 1).padStart(2, '0')}`,
        slug: `queued-${i + 1}`,
        status: 'PENDING',
        revision: 1,
        submittedAt: new Date(Date.UTC(2020, 0, i + 1)),
        createdAt: new Date(Date.UTC(2020, 0, i + 1)),
      })),
    ),
  );
  await admin.goto('/admin/organizations');
  await expect(admin.getByRole('link', { name: 'Queued 20' })).toBeVisible();
  await expect(admin.getByRole('link', { name: 'Queued 21' })).toHaveCount(0);
  await button(admin, 'Load more').click();
  await expect(admin.getByRole('link', { name: 'Queued 21' })).toBeVisible();
  await withDatabase((db) => db.collection('organizations').deleteMany({ slug: /^queued-/ }));
});

test('invitations and membership: replace, cancel, join, roles, removal', async ({ browser }) => {
  test.setTimeout(120_000);
  const { owner, orgId } = await approvedOrganization(browser, 'Invite Labs');
  const { page } = owner;
  await tab(page, 'Members').click();

  // Resending replaces the invitation: the first link stops working.
  const email = uniqueEmail('recruiter');
  await invite(owner, email);
  const first = await emailLink(email, '/invite');
  await page.getByRole('button', { name: `Resend the invitation to ${email}` }).click();
  await expect(page.getByText(`A new invitation was sent to ${email}.`)).toBeVisible();
  const link = await emailLink(email, '/invite', { after: 1 });
  expect(link).not.toBe(first);

  // A cancelled invitation stops working too.
  const cancelled = uniqueEmail('cancelled');
  await invite(owner, cancelled);
  const cancelledLink = await emailLink(cancelled, '/invite');
  await page.getByRole('button', { name: `Cancel the invitation to ${cancelled}` }).click();
  await expect(page.getByText(`The invitation to ${cancelled} was cancelled.`)).toBeVisible();

  await resetRateLimits();
  const recruiter = await newPerson(browser);
  await expectUnusable(recruiter, first);
  await expectUnusable(recruiter, cancelledLink);

  // Someone else's account can't use the link, and can't see the organization.
  const outsider = await signedInEmployer(browser, 'Olive Outsider', 'outsider');
  await openInvite(outsider.page, link);
  await button(outsider.page, 'Accept invitation').click();
  await expect(outsider.page.getByText('This invitation is for a different address')).toBeVisible();
  const peek = await outsider.page.request.get(`/api/organizations/${orgId}/members`);
  expect(peek.status()).toBe(404);

  // The invited person has no account yet.
  await resetRateLimits();
  const requests = [];
  recruiter.on('request', (request) => requests.push(request.url()));
  await openInvite(recruiter, link);
  await expect(recruiter.getByRole('heading', { name: 'Join Invite Labs' })).toBeVisible();
  await expect(recruiter).toHaveURL(/\/invite$/);
  await recruiter.getByRole('link', { name: 'Create an employer account' }).click();
  await expect(recruiter.getByRole('radio', { name: /Employer/ })).toBeChecked();
  await recruiter.getByLabel('Full name').fill('Rex Recruiter');
  await recruiter.getByLabel('Email').fill(email);
  await recruiter.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await button(recruiter, 'Create account').click();
  await expect(recruiter.getByText('open your invitation link', { exact: false })).toBeVisible();
  await recruiter.goto(await emailLink(email, '/verify-email'));
  await expect(recruiter.getByRole('heading', { name: 'Email verified' })).toBeVisible();
  await recruiter.goto('/login');
  await signIn(recruiter, email);
  await expect(recruiter).toHaveURL(/\/employer$/);
  await openInvite(recruiter, link);
  await button(recruiter, 'Accept invitation').click();
  await expect(recruiter.getByRole('heading', { name: "You've joined Invite Labs" })).toBeVisible();

  // The token never travelled in a URL the servers saw, and was never stored.
  expect(requests.filter((url) => url.includes(tokenOf(link)))).toEqual([]);
  const stored = await recruiter.evaluate(
    () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
  );
  expect(stored).toBe('{}{}');
  await expectUnusable(recruiter, link); // single use

  // A recruiter reads, and the server refuses the rest.
  await recruiter.goto('/employer/organization/members');
  await expect(recruiter.getByText('(you)')).toBeVisible();
  await expect(recruiter.getByRole('button', { name: /Remove|Make |Send invitation/ })).toHaveCount(
    0,
  );
  const forbidden = await api(recruiter, 'POST', `/api/organizations/${orgId}/invites`, {
    email: uniqueEmail('sneaky'),
    role: 'OWNER',
  });
  expect(forbidden.status()).toBe(403);

  // Roles, both ways.
  await page.reload();
  await button(page, 'Make owner: Rex Recruiter').click();
  await expect(page.getByText('Rex Recruiter is now an owner.')).toBeVisible();
  await button(page, 'Make recruiter: Rex Recruiter').click();
  await expect(page.getByText('Rex Recruiter is now a recruiter.')).toBeVisible();

  // The only owner can neither leave nor delete their account while others remain.
  await tab(page, 'Details').click();
  await expect(page.getByText("You're the only owner", { exact: false })).toBeVisible();
  await expect(button(page, 'Leave organization')).toHaveCount(0);
  await deleteAccount(page);
  await expect(page.getByText('Your organization needs an owner')).toBeVisible();

  // Removal takes effect on the removed person's next page.
  await page.getByRole('link', { name: 'Go to members' }).click();
  await button(page, 'Remove Rex Recruiter').click();
  await expect(page.getByText('Rex Recruiter was removed.')).toBeVisible();
  await tab(recruiter, 'Overview').click();
  await expect(recruiter.getByText("You don't belong to an organization")).toBeVisible();
  const gone = await recruiter.request.get(`/api/organizations/${orgId}/members`);
  expect(gone.status()).toBe(404);
});

test('account deletion: a co-owner leaves it standing; the only member removes it', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const admin = await signedInAdmin(browser);
  const founder = await signedInEmployer(browser, 'Fay Founder', 'founder');
  const orgId = await createOrganization(founder, 'Deletion Labs');
  await openReview(admin, 'Deletion Labs');
  await admin.getByLabel('Reason for not approving').fill('Fay Founder left the website blank.');
  await button(admin, 'Reject').click();
  await expect(admin.getByText('Deletion Labs was not approved.')).toBeVisible();
  await founder.page.reload();
  await button(founder.page, 'Send for review again').click();
  await expect(button(founder.page, 'Check status')).toBeVisible();
  await approve(admin, 'Deletion Labs');

  await resetRateLimits();
  const second = await signedInEmployer(browser, 'Cory Coowner', 'coowner');
  await founder.page.reload();
  await tab(founder.page, 'Members').click();
  await invite(founder, second.email, 'Owner');
  await openInvite(second.page, await emailLink(second.email, '/invite'));
  await button(second.page, 'Accept invitation').click();
  await expect(
    second.page.getByRole('heading', { name: "You've joined Deletion Labs" }),
  ).toBeVisible();

  // One of two owners deletes their account: the organization stays.
  await deleteAccount(founder.page);
  await expect(founder.page.getByText('Your account has been deleted')).toBeVisible();
  await second.page.goto('/employer/organization/members');
  await expect(second.page.getByText('(you)')).toBeVisible();
  await expect(second.page.getByText('Fay Founder')).toHaveCount(0);

  // The only remaining member leaves by deleting their account: it goes with them.
  await deleteAccount(second.page);
  await expect(second.page.getByText('Your account has been deleted')).toBeVisible();
  await admin.reload();
  await expect(admin.getByText('Organization not found.')).toBeVisible();

  // What the database keeps: the events, without the reason or the people.
  await withDatabase(async (db) => {
    const { ObjectId } = (await import('mongoose')).default.Types;
    const id = new ObjectId(orgId);
    for (const [collection, filter] of [
      ['organizations', { _id: id }],
      ['organizationmembers', { orgId: id }],
      ['organizationinvites', { orgId: id }],
      ['users', { email: { $in: [founder.email, second.email] } }],
    ]) {
      expect(await db.collection(collection).countDocuments(filter), collection).toBe(0);
    }
    const trail = await db
      .collection('auditlogs')
      .find({ targetId: id })
      .sort({ _id: 1 })
      .toArray();
    expect(trail.map((entry) => entry.action)).toEqual([
      'ORG_CREATED',
      'ORG_REJECTED',
      'ORG_RESUBMITTED',
      'ORG_APPROVED',
      'ORG_MEMBER_JOINED',
      'ORG_MEMBER_REMOVED',
      'ORG_DELETED',
    ]);
    expect(trail[1].details).toEqual({ revision: 1, reasonRedacted: true });
    const everything = JSON.stringify(trail);
    expect(everything).not.toContain('Fay Founder');
    expect(everything).not.toContain('@');
    // The only people still named are the admin who reviewed it.
    const actors = new Set(trail.filter((e) => e.actorId).map((e) => String(e.actorId)));
    const adminUsers = await db.collection('users').find({ role: 'ADMIN' }).toArray();
    for (const actor of actors) {
      expect(adminUsers.map((u) => String(u._id))).toContain(actor);
    }
    expect(trail.some((entry) => entry.subjectId)).toBe(false);
  });
});

test('every organization request the app makes succeeded against the real API', () => {
  const expected = [
    'GET /api/organizations/me',
    'POST /api/organizations',
    'PATCH /api/organizations/:id',
    'POST /api/organizations/:id/resubmit',
    'GET /api/organizations/:id/members',
    'PATCH /api/organizations/:id/members/:id',
    'DELETE /api/organizations/:id/members/:id',
    'GET /api/organizations/:id/invites',
    'POST /api/organizations/:id/invites',
    'DELETE /api/organizations/:id/invites/:id',
    'POST /api/invites/preview',
    'POST /api/invites/accept',
    'GET /api/admin/organizations',
    'GET /api/admin/organizations/:id',
    'POST /api/admin/organizations/:id/approve',
    'POST /api/admin/organizations/:id/reject',
    'POST /api/admin/organizations/:id/suspend',
    'POST /api/admin/organizations/:id/reactivate',
    'DELETE /api/users/me',
  ];
  expect(expected.filter((request) => !succeeded.has(request))).toEqual([]);
});
