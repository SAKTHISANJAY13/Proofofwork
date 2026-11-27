import { expect, test } from '@playwright/test';
import {
  NEW_PASSWORD,
  PASSWORD,
  emailLink,
  registerAndVerify,
  resetRateLimits,
  signIn,
  uniqueEmail,
} from './helpers.js';

test.beforeEach(resetRateLimits);

test('student: register → verify by email link → sign in → session survives reload → sign out', async ({
  page,
}) => {
  const email = uniqueEmail('student');
  await registerAndVerify(page, { email, name: 'Ada Lovelace' });

  // The token was removed from the address bar after use.
  expect(new URL(page.url()).hash).toBe('');

  await page.getByRole('main').getByRole('link', { name: 'Sign in' }).click();
  await signIn(page, email);
  await expect(page).toHaveURL(/\/student$/);
  await expect(page.getByRole('heading', { name: 'Student workspace' })).toBeVisible();
  await expect(page.getByTestId('signed-in-as')).toHaveText('Ada Lovelace · Student');

  // Cookies: session cookies are HttpOnly; only the CSRF cookie is readable.
  const cookies = await page.context().cookies();
  const byName = Object.fromEntries(cookies.map((c) => [c.name, c]));
  expect(byName.pw_at.httpOnly).toBe(true);
  expect(byName.pw_rt.httpOnly).toBe(true);
  expect(byName.pw_rt.sameSite).toBe('Strict');
  expect(byName.pw_csrf.httpOnly).toBe(false);
  // Runs inside the browser page, where `document` exists.
  // eslint-disable-next-line no-undef
  expect(await page.evaluate(() => document.cookie)).not.toMatch(/pw_(at|rt)=/);

  await page.reload();
  await expect(page.getByTestId('signed-in-as')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/student');
  await expect(page).toHaveURL(/\/login\?next=%2Fstudent$/);
});

test('registering an existing email looks identical and sends a neutral email', async ({
  page,
}) => {
  const email = uniqueEmail('dup');
  await registerAndVerify(page, { email });
  await page.goto('/register');
  await page.getByLabel('Full name').fill('Someone Else');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('another long passphrase');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
});

test('protected page → sign in → returns to the page that was asked for', async ({ page }) => {
  const email = uniqueEmail('next');
  await registerAndVerify(page, { email });
  await page.goto('/settings/security');
  await expect(page).toHaveURL(/\/login\?next=%2Fsettings%2Fsecurity$/);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/settings\/security$/);
  await expect(page.getByRole('heading', { name: 'Account security' })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Email address' }).getByText('Verified'),
  ).toBeVisible();
});

test('wrong password and weak password errors come from the real API', async ({ page }) => {
  const email = uniqueEmail('errors');
  await registerAndVerify(page, { email });
  await page.goto('/login');
  await signIn(page, email, 'definitely not right');
  await expect(page.getByRole('alert')).toContainText('Email or password is incorrect');

  await page.goto('/register');
  await page.getByLabel('Full name').fill('Weak Pass');
  await page.getByLabel('Email').fill(uniqueEmail('weak'));
  await page.getByLabel('Password', { exact: true }).fill('1qaz2wsx3edc'); // on the blocklist
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText(/too common/)).toBeVisible();
});

test('forgot password → reset via emailed link → old sessions end → sign in with new password', async ({
  browser,
}) => {
  const email = uniqueEmail('reset');
  const device = await browser.newPage();
  await registerAndVerify(device, { email });
  await device.goto('/login');
  await signIn(device, email);
  await expect(device).toHaveURL(/\/student$/);

  const page = await browser.newPage();
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText(/If an account exists for/)).toBeVisible();

  await page.goto(await emailLink(email, '/reset-password'));
  await page.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel('Confirm new password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.getByRole('heading', { name: 'Password updated' })).toBeVisible();

  // The other "device" was signed out by the reset.
  await device.reload();
  await expect(device).toHaveURL(/\/login/);

  await page.getByRole('link', { name: /sign in with your new password/i }).click();
  await signIn(page, email, NEW_PASSWORD);
  await expect(page).toHaveURL(/\/student$/);
});

test('change password keeps this device signed in and signs other devices out', async ({
  browser,
}) => {
  const email = uniqueEmail('change');
  const laptop = await (await browser.newContext()).newPage();
  await registerAndVerify(laptop, { email });
  await laptop.goto('/login');
  await signIn(laptop, email);
  const phone = await (await browser.newContext()).newPage();
  await phone.goto('/login');
  await signIn(phone, email);
  await expect(phone).toHaveURL(/\/student$/);

  await laptop.goto('/settings/security');
  await laptop.getByLabel('Current password').fill(PASSWORD);
  await laptop.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
  await laptop.getByLabel('Confirm new password').fill(NEW_PASSWORD);
  await laptop.getByRole('button', { name: 'Change password' }).click();
  await expect(laptop.getByText('Password changed')).toBeVisible();

  await laptop.reload();
  await expect(laptop.getByRole('heading', { name: 'Account security' })).toBeVisible();
  await phone.reload();
  await expect(phone).toHaveURL(/\/login/);
});

test('signing out in one tab signs out the other tabs (BroadcastChannel)', async ({ context }) => {
  const email = uniqueEmail('tabs');
  const tabA = await context.newPage();
  await registerAndVerify(tabA, { email });
  await tabA.goto('/login');
  await signIn(tabA, email);
  await expect(tabA).toHaveURL(/\/student$/);
  const tabB = await context.newPage();
  await tabB.goto('/student');
  await expect(tabB.getByTestId('signed-in-as')).toBeVisible();

  await tabA.getByRole('button', { name: 'Sign out' }).click();
  await expect(tabB.getByRole('link', { name: 'Create account' })).toBeVisible();
  await expect(tabB).toHaveURL(/\/login/);
});

test('employer cannot open student pages (role guard)', async ({ page }) => {
  const email = uniqueEmail('employer');
  await registerAndVerify(page, { email, role: 'Employer', name: 'Grace Hopper' });
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(/\/employer$/);
  await page.goto('/student');
  await expect(page).toHaveURL(/\/employer$/);
  await expect(page.getByTestId('signed-in-as')).toHaveText('Grace Hopper · Employer');
});

test('delete account: typed confirmation + password, then the account is gone', async ({
  page,
}) => {
  const email = uniqueEmail('delete');
  await registerAndVerify(page, { email });
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(/\/student$/); // wait for sign-in to finish before navigating
  await page.goto('/settings/security');

  const button = page.getByRole('button', { name: 'Permanently delete my account' });
  await expect(button).toBeDisabled();
  await page.getByLabel('Type "DELETE" to confirm').fill('DELETE');
  await page.getByLabel('Your password').fill('wrong password here');
  await button.click();
  await expect(page.getByText('Your password is incorrect.')).toBeVisible();

  await page.getByLabel('Your password').fill(PASSWORD);
  await button.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText('Your account has been deleted')).toBeVisible();

  // Same browser keeps working (fresh CSRF token), but the account no longer exists.
  await page
    .getByRole('navigation', { name: 'Account' })
    .getByRole('link', { name: 'Sign in' })
    .click();
  await signIn(page, email);
  await expect(page.getByRole('alert')).toContainText('Email or password is incorrect');
});

test('unverified users see the banner and can resend the verification email', async ({ page }) => {
  const email = uniqueEmail('unverified');
  await page.goto('/register');
  await page.getByLabel('Full name').fill('Not Yet');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await emailLink(email, '/verify-email');
  await page.goto('/login');
  await signIn(page, email);
  await expect(page.getByText(/Verify your email address to submit solutions/)).toBeVisible();
  await page.getByRole('button', { name: 'Resend verification email' }).first().click();
  await expect(page.getByText('Check your inbox for a new link.').first()).toBeVisible();
  // A second, newer link arrives and works.
  await page.goto(await emailLink(email, '/verify-email', { after: 1 }));
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible();
});
