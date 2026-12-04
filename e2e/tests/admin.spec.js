/**
 * Administration against the real stack with **no sandbox**: review an organization,
 * suspend and reactivate an account, recalculate evidence in the worker, read the
 * operations page and the audit log, and refuse everyone else.
 */
/* global document */ // used inside page.evaluate
import { expect, test } from '@playwright/test';
import {
  PASSWORD,
  api,
  createAdmin,
  registerAndVerify,
  resetRateLimits,
  signIn,
  uniqueEmail,
  withDatabase,
} from './helpers.js';

test.describe.configure({ mode: 'serial' });
test.beforeEach(resetRateLimits);

const SHOTS = process.env.E2E_SHOTS;
const studentEmail = uniqueEmail('admin-student');
const employerEmail = uniqueEmail('admin-employer');
const ORG = `E2E Admin Org ${Date.now()}`;

let admin;
let student;
let employer;

const newPage = async (browser) => (await browser.newContext()).newPage();
const tab = (name) =>
  admin.getByRole('navigation', { name: 'Administration' }).getByRole('link', { name });
const heading = (name) => admin.getByRole('heading', { level: 1, name });
const button = (name) => admin.getByRole('button', { name });

async function narrow(name) {
  await admin.setViewportSize({ width: 390, height: 844 });
  const overflow = await admin.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, name).toBeLessThanOrEqual(0);
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/${name}-390.png`, fullPage: true });
  await admin.setViewportSize({ width: 1280, height: 720 });
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(90_000);
  await resetRateLimits();
  student = await newPage(browser);
  await registerAndVerify(student, { email: studentEmail, name: 'E2E Suspended Student' });
  await student.goto('/login');
  await signIn(student, studentEmail);
  await expect(student).toHaveURL(/\/student$/);

  employer = await newPage(browser);
  await registerAndVerify(employer, { email: employerEmail, role: 'Employer' });
  await employer.goto('/login');
  await signIn(employer, employerEmail);
  await expect(employer).toHaveURL(/\/employer$/);
  const created = await api(employer, 'POST', '/api/organizations', { name: ORG });
  expect(created.status(), await created.text()).toBe(201);

  // Something for the rebuild to mark (no sandbox, so no real results).
  await withDatabase(async (db) => {
    const user = await db.collection('users').findOne({ email: studentEmail });
    await db.collection('evidencestates').insertOne({
      studentId: user._id,
      revision: 1,
      appliedRevision: 1,
      rulesVersion: 'v1',
      dueAt: null,
      failures: 0,
    });
  });

  const email = uniqueEmail('admin-console');
  createAdmin(email);
  admin = await newPage(browser);
  admin.on('dialog', (dialog) => dialog.accept());
  await admin.goto('/login');
  await signIn(admin, email, PASSWORD);
  await expect(admin).toHaveURL(/\/admin$/);
});

test('reviews a pending organization from the overview', async () => {
  await expect(heading('Admin workspace')).toBeVisible();
  await expect(admin.getByText(/waiting for review\./)).toBeVisible();
  await narrow('admin-overview');
  await admin.getByRole('link', { name: 'Review organizations' }).click();
  await admin.getByLabel('Organization name').fill(ORG);
  await button('Search').click();
  await admin.getByRole('link', { name: new RegExp(ORG) }).click();
  await expect(heading(ORG)).toBeVisible();
  await expect(admin.getByRole('region', { name: 'Members' })).toContainText(employerEmail);
  await button('Approve').click();
  await expect(admin.getByText(`${ORG} was approved.`)).toBeVisible();
  await narrow('admin-organization');
});

test('suspends an account, which ends its session, and reactivates it', async () => {
  await tab('Users').click();
  await admin.getByLabel('Name or email').fill(studentEmail);
  await button('Search').click();
  await expect(admin.getByText(studentEmail)).toBeVisible();
  await narrow('admin-users');
  await admin.getByRole('link', { name: new RegExp(studentEmail) }).click();
  await admin.getByLabel('Reason for suspending').fill('E2E: shared account');
  await button('Suspend account').click();
  await expect(admin.getByText('E2E Suspended Student was suspended.')).toBeVisible();
  await narrow('admin-user');

  expect((await student.request.get('/api/auth/me')).ok()).toBe(false);
  await student.goto('/student');
  await expect(student).toHaveURL(/\/login/);
  await signIn(student, studentEmail);
  await expect(student.getByText(/suspended/i)).toBeVisible();

  await button('Reactivate account').click();
  await expect(admin.getByText('E2E Suspended Student was reactivated.')).toBeVisible();
  await student.goto('/login');
  await signIn(student, studentEmail);
  await expect(student).toHaveURL(/\/student$/);
});

test('reaches challenges and skills, and the worker completes a rebuild', async () => {
  await tab('Challenges').click();
  await expect(heading('Manage challenges')).toBeVisible();
  await tab('Skills').click();
  await expect(admin.getByText(/Claims:/).first()).toBeVisible();
  await narrow('admin-skills');

  await tab('Evidence').click();
  await button('Recalculate all').click();
  await expect(admin.getByText(/^Requested\./)).toBeVisible();
  await expect
    .poll(
      async () => {
        await button('Refresh').click();
        return admin.getByText(/rebuild finished/).count();
      },
      { timeout: 20_000, intervals: [1_000] },
    )
    .toBe(1);
  await expect(button('Recalculate all')).toBeEnabled();
  await narrow('admin-evidence');
});

test('shows the worker and the audit trail', async () => {
  await tab('Operations').click();
  // The first beat may follow the worker's start by a moment.
  await expect
    .poll(
      async () => {
        await button('Check again').click();
        return admin.getByText('Not configured').count();
      },
      { timeout: 25_000, intervals: [2_000] },
    )
    .toBeGreaterThan(0);
  await narrow('admin-operations');

  await tab('Audit').click();
  for (const text of ['Account suspended', 'Account reactivated', 'Organization approved']) {
    await expect(
      admin.getByRole('main').getByRole('listitem').filter({ hasText: text }).first(),
    ).toBeVisible();
  }
  await expect(admin.getByText('Reason: E2E: shared account').first()).toBeVisible();
  await narrow('admin-audit');
});

test('refuses students and employers', async () => {
  for (const page of [student, employer]) {
    for (const path of ['users', 'stats', 'operations', 'audit-logs', 'skills']) {
      expect((await page.request.get(`/api/admin/${path}`)).status(), path).toBe(403);
    }
    await page.goto('/admin/users');
    await expect(page).not.toHaveURL(/\/admin/);
  }
});
