/**
 * The student dashboard against the real stack with **no sandbox**: an empty account,
 * navigation, a claim and a submission that stays queued, and a phone-width screen.
 * What it shows after grading is checked in evidence.spec.js.
 */
/* global document */ // used inside page.evaluate
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  api,
  createAdmin,
  registerAndVerify,
  resetRateLimits,
  signIn,
  uniqueEmail,
} from './helpers.js';

test.describe.configure({ mode: 'serial' });
test.beforeEach(resetRateLimits);

const SHOTS = process.env.E2E_SHOTS;
const CHALLENGE = { title: 'E2E Dashboard Sum', slug: 'e2e-dashboard-sum' };

let admin;
let student;
let challenge;
let skill;

const json = async (response) => {
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data;
};
const region = (name) => student.getByRole('region', { name, exact: true });
const heading = (name) => student.getByRole('heading', { level: 1, name, exact: true });
const figure = (label) =>
  region('Overview').locator('dl > div').filter({ hasText: label }).locator('dd');

async function openDashboard() {
  await student.goto('/student');
  await expect(heading('Student workspace')).toBeVisible();
}

test.beforeAll(async ({ browser }) => {
  const adminEmail = uniqueEmail('dashboard-admin');
  createAdmin(adminEmail);
  admin = await (await browser.newContext()).newPage();
  await admin.goto('/login');
  await signIn(admin, adminEmail);
  await expect(admin).toHaveURL(/\/admin$/);

  const topics = await json(await api(admin, 'GET', '/api/skills?kind=TOPIC&limit=50'));
  skill = topics.find((t) => t.slug === 'strings');
  challenge = await json(
    await api(admin, 'POST', '/api/admin/challenges', {
      ...CHALLENGE,
      difficulty: 'EASY',
      topicIds: [skill.id],
      statement: 'Print the sum.',
      inputFormat: 'Two integers.',
      outputFormat: 'One integer.',
      constraints: 'Small.',
      referenceSolution: { language: 'cpp17', sourceCode: 'int main() {}\n' },
    }),
  );
  const base = `/api/admin/challenges/${challenge.id}`;
  for (const [visibility, input] of [
    ['PUBLIC', '1 2\n'],
    ['HIDDEN', '2 1\n'],
  ]) {
    challenge = await json(
      await api(admin, 'POST', `${base}/draft/tests`, {
        revision: challenge.revision,
        visibility,
        input,
        expectedOutput: '3\n',
      }),
    );
  }
  challenge = await json(
    await api(admin, 'POST', `${base}/publish`, { revision: challenge.revision }),
  );

  student = await (await browser.newContext()).newPage();
  const email = uniqueEmail('dashboard-student');
  await registerAndVerify(student, { email, name: 'E2E Dashboard Student' });
  await student.goto('/login');
  await signIn(student, email);
  await expect(student).toHaveURL(/\/student$/);
});

/** Leave nothing published for the journeys that run after this one. */
test.afterAll(async () => {
  await api(admin, 'POST', `/api/admin/challenges/${challenge.id}/archive`, {
    revision: challenge.revision,
  });
});

test('a new student sees an empty, honest dashboard and can get around', async () => {
  await openDashboard();
  await expect(student.getByText('Welcome, E2E Dashboard Student')).toBeVisible();
  await expect(figure('Profile complete')).toHaveText('0%');
  await expect(figure('Challenges passed')).toHaveText('0');
  await expect(region('Skill evidence')).toContainText('No skills yet');
  await expect(region('Recent submissions')).toContainText('You haven’t submitted anything yet');
  await expect(region('Visibility')).toContainText('Employers can’t find you.');
  await expect(region('Next steps')).toContainText('Solve your first challenge');

  const nav = student.getByRole('navigation', { name: 'Dashboard' });
  await nav.getByRole('link', { name: 'Browse challenges' }).click();
  await expect(student).toHaveURL(/\/challenges$/);
  await openDashboard();
  await nav.getByRole('link', { name: 'Your submissions' }).click();
  await expect(heading('Your submissions')).toBeVisible();
  await openDashboard();
  await region('Profile completion').getByRole('link', { name: 'Claim at least 3 skills' }).click();
  await expect(student).toHaveURL(/\/student\/profile#skills$/);
  await expect(student.getByRole('region', { name: 'Skills', exact: true })).toBeInViewport();
});

test('a claim stays a claim, and a waiting submission stays queued', async () => {
  expect(
    (await api(student, 'POST', '/api/students/me/skills', { skillId: skill.id })).status(),
  ).toBe(201);
  const sent = await api(student, 'POST', '/api/submissions', {
    challenge: CHALLENGE.slug,
    version: 1,
    language: 'cpp17',
    sourceCode: 'int main() {}\n',
    requestId: randomUUID(),
  });
  expect(sent.status()).toBe(202);

  await openDashboard();
  await expect(figure('Skills claimed')).toHaveText('1');
  await expect(figure('Skills assessed')).toHaveText('0');
  await expect(figure('Skills demonstrated')).toHaveText('0');
  const row = student.getByRole('list', { name: 'Recent submissions' }).getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(CHALLENGE.title);
  await expect(row).toContainText('Queued');
  await expect(row).not.toContainText(/Accepted|Completed/);
  await expect(student.getByRole('button', { name: 'Refresh results' })).toBeVisible();

  await student.setViewportSize({ width: 390, height: 844 });
  const overflow = await student.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  if (SHOTS) await student.screenshot({ path: `${SHOTS}/dashboard-390.png`, fullPage: true });
  await student.setViewportSize({ width: 1280, height: 720 });
  if (SHOTS) await student.screenshot({ path: `${SHOTS}/dashboard.png`, fullPage: true });

  await row.getByRole('link').click();
  await expect(student).toHaveURL(/\/submissions\/[a-f0-9]{24}$/);
  await openDashboard();
  await student.getByRole('link', { name: `View evidence for ${skill.name}` }).click();
  await expect(heading(skill.name)).toBeVisible();
});
