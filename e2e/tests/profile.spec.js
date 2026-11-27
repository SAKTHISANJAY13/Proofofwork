import { expect, test } from '@playwright/test';
import { registerAndVerify, resetRateLimits, signIn, uniqueEmail } from './helpers.js';

test.beforeEach(resetRateLimits);

async function signedInStudent(page, { name = 'Ada Lovelace', tag = 'profile' } = {}) {
  const email = uniqueEmail(tag);
  await registerAndVerify(page, { email, name });
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(/\/student$/);
  await page.goto('/student/profile');
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return email;
}

const section = (page, name) => page.getByRole('region', { name, exact: true });

async function claim(page, query, name) {
  const search = page.getByRole('combobox', { name: 'Search skills' });
  await search.fill(query);
  await page.getByRole('listbox', { name: 'Skills' }).getByRole('option', { name }).click();
  await expect(page.getByRole('button', { name: `Remove ${name}`, exact: false })).toBeVisible();
}

test('student completes a profile, claims skills, shares it, and revokes the link', async ({
  page,
  browser,
}) => {
  const email = await signedInStudent(page);
  const progress = page.getByRole('progressbar', { name: 'Profile completion' });
  await expect(progress).toHaveAttribute('aria-valuenow', '0');

  await page.getByRole('button', { name: 'Edit basic info' }).click();
  await page.getByLabel('Headline (optional)').fill('Computer science student');
  await page
    .getByLabel('Bio (optional)')
    .fill('I enjoy graph problems and building small tools in C++ on weekends.');
  await page.getByLabel('Location (optional)').fill('Chennai, India');
  await section(page, 'Basic info').getByRole('button', { name: 'Save' }).click();
  await expect(section(page, 'Basic info').getByText('Saved')).toBeVisible();

  await page.getByRole('button', { name: 'Edit education' }).click();
  await page.getByLabel('College or university').fill('Anna University');
  await page.getByLabel('Degree', { exact: true }).fill('B.E.');
  await page.getByLabel('Field of study / department').fill('Computer Science');
  await page.getByLabel('Graduation year').selectOption('2027');
  await section(page, 'Education').getByRole('button', { name: 'Save' }).click();
  await expect(section(page, 'Education').getByText('Anna University')).toBeVisible();

  await page.getByRole('button', { name: 'Edit links' }).click();
  await page.getByLabel('GitHub').fill('github.com/ada-lovelace');
  await section(page, 'Links').getByRole('button', { name: 'Save' }).click();
  await expect(section(page, 'Links').getByRole('link', { name: /ada-lovelace/ })).toBeVisible();
  await expect(progress).toHaveAttribute('aria-valuenow', '80');

  await claim(page, 'c++', 'C++');
  await claim(page, 'dp', 'Dynamic Programming');
  await claim(page, 'git', 'Git');
  await expect(page.getByText('3 / 30 claimed')).toBeVisible();
  await expect(progress).toHaveAttribute('aria-valuenow', '100');

  // Everything survives a reload (it came from the real database).
  await page.reload();
  await expect(page.getByRole('button', { name: 'Remove Git' })).toBeVisible();
  await expect(progress).toHaveAttribute('aria-valuenow', '100');

  const discover = page.getByRole('switch', { name: 'Let verified employers discover me' });
  await discover.click();
  await expect(discover).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('button', { name: 'Create public link' }).click();
  const linkField = page.getByLabel('Your public profile link');
  const firstLink = await linkField.inputValue();
  expect(firstLink).toMatch(/^http:\/\/localhost:5174\/p#[A-Za-z0-9_-]{43}$/);
  const token = firstLink.split('#')[1];
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.getByText('Link copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(firstLink);
  const storage = await page.evaluate(
    () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
  );
  expect(storage).not.toContain(token);

  // A separate, signed-out browser opens the link.
  const anonymous = await (await browser.newContext()).newPage();
  const requests = [];
  anonymous.on('request', (r) => requests.push({ url: r.url(), headers: r.headers() }));
  const [response] = await Promise.all([
    anonymous.waitForResponse((r) => r.url().endsWith('/api/public/profile')),
    anonymous.goto(firstLink),
  ]);
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('no-store');
  await expect(anonymous.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();
  await expect(anonymous.getByText('Claimed skills are self-reported')).toBeVisible();
  await expect(anonymous.locator('body')).not.toContainText(email);
  expect(new URL(anonymous.url()).hash).toBe('');
  expect(anonymous.url()).toBe('http://localhost:5174/p');
  expect(await anonymous.evaluate(() => window.history.length)).toBeLessThanOrEqual(2); // eslint-disable-line no-undef
  // The token went only in the header: never in any request URL.
  expect(requests.filter((r) => r.url.includes(token))).toEqual([]);
  const withToken = requests.filter((r) => Object.values(r.headers).some((v) => v.includes(token)));
  expect(withToken.map((r) => new URL(r.url).pathname)).toEqual(['/api/public/profile']);
  expect(withToken[0].headers['x-profile-token']).toBe(token);
  // Reloading has no key any more: it asks for the original link.
  await anonymous.reload();
  await expect(anonymous.getByRole('heading', { name: 'This link is incomplete' })).toBeVisible();

  // Regenerating kills the first link.
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Create a new link' }).click();
  await expect(linkField).not.toHaveValue(firstLink);
  const secondLink = await linkField.inputValue();
  await anonymous.goto(firstLink);
  await expect(
    anonymous.getByRole('heading', { name: "This profile isn't available" }),
  ).toBeVisible();
  await anonymous.goto(secondLink);
  await expect(anonymous.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible();

  // Revoking kills the second.
  await page.getByRole('button', { name: 'Revoke link' }).click();
  await expect(page.getByText('No public link.')).toBeVisible();
  await anonymous.goto('/');
  await anonymous.goto(secondLink);
  await expect(
    anonymous.getByRole('heading', { name: "This profile isn't available" }),
  ).toBeVisible();
  await anonymous.context().close();

  // Removing a claim.
  await page.getByRole('button', { name: 'Remove Git' }).click();
  await expect(page.getByText('2 / 30 claimed')).toBeVisible();
  await expect(progress).toHaveAttribute('aria-valuenow', '80');
});

test('unsaved changes are protected, and validation matches the server', async ({ page }) => {
  await signedInStudent(page, { tag: 'unsaved' });
  await page.getByRole('button', { name: 'Edit links' }).click();
  await page.getByLabel('GitHub').fill('https://gitlab.com/ada');
  await section(page, 'Links').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Use your GitHub profile URL/)).toBeVisible();

  // The confirmation appears after the click: wait for it before answering.
  let asked = page.waitForEvent('dialog');
  await page.getByRole('link', { name: 'Security' }).click();
  const stay = await asked;
  expect(stay.message()).toContain('unsaved changes');
  await stay.dismiss(); // "Leave?" → stay
  await expect(page).toHaveURL(/\/student\/profile$/);
  await expect(page.getByLabel('GitHub')).toHaveValue('https://gitlab.com/ada');

  asked = page.waitForEvent('dialog');
  await page.getByRole('link', { name: 'Security' }).click();
  await (await asked).accept();
  await expect(page).toHaveURL(/\/settings\/security$/);
});

test('unverified students cannot share; employers cannot open student pages', async ({ page }) => {
  const email = uniqueEmail('unverified-share');
  await page.goto('/register');
  await page.getByLabel('Full name').fill('Not Verified');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery staple');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(/\/student$/); // wait for sign-in before navigating
  await page.goto('/student/profile');
  await expect(
    page.getByRole('switch', { name: 'Let verified employers discover me' }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Create public link' })).toBeDisabled();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/); // sign-out has finished
  const employer = uniqueEmail('emp-profile');
  await registerAndVerify(page, { email: employer, role: 'Employer', name: 'Grace Hopper' });
  await page.goto('/login');
  await signIn(page, employer);
  await expect(page).toHaveURL(/\/employer$/);
  await page.goto('/student/profile');
  await expect(page).toHaveURL(/\/employer$/);
});
