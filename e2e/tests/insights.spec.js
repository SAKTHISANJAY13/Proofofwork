/**
 * Skill guidance against the real stack with **no sandbox and no AI provider**: the
 * facts, a rule-based suggestion that leads to its challenge, a plain statement that
 * AI explanations aren't available, and a phone-width screen. No paid call is possible.
 */
/* global document */ // used inside page.evaluate
import { expect, test } from '@playwright/test';
import {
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
const CHALLENGE = { title: 'E2E Guidance Sum', slug: 'e2e-guidance-sum' };

let admin;
let student;
let challenge;

const json = async (response) => {
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data;
};
const region = (name) => student.getByRole('region', { name, exact: true });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(90_000);
  const adminEmail = uniqueEmail('insights-admin');
  createAdmin(adminEmail);
  admin = await (await browser.newContext()).newPage();
  await admin.goto('/login');
  await signIn(admin, adminEmail);
  await expect(admin).toHaveURL(/\/admin$/);

  const topics = await json(await api(admin, 'GET', '/api/skills?kind=TOPIC&limit=50'));
  challenge = await json(
    await api(admin, 'POST', '/api/admin/challenges', {
      ...CHALLENGE,
      difficulty: 'EASY',
      topicIds: [topics.find((t) => t.slug === 'strings').id],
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
  // Only the sandbox can validate a version; stand in for it here.
  await withDatabase(async (db) => {
    const { currentVersionId } = await db
      .collection('challenges')
      .findOne({ slug: CHALLENGE.slug });
    await db
      .collection('challengeversions')
      .updateOne({ _id: currentVersionId }, { $set: { validatedAt: new Date() } });
  });

  student = await (await browser.newContext()).newPage();
  const email = uniqueEmail('insights-student');
  await registerAndVerify(student, { email, name: 'E2E Guidance Student' });
  await student.goto('/login');
  await signIn(student, email);
  await expect(student).toHaveURL(/\/student$/);
});

/** Leave nothing published for the journeys that run after this one. */
test.afterAll(async () => {
  await json(
    await api(admin, 'POST', `/api/admin/challenges/${challenge.id}/archive`, {
      revision: challenge.revision,
    }),
  );
});

test('a new student sees what is unknown, a suggestion and no AI', async () => {
  await student.getByRole('link', { name: 'Open skill guidance' }).click();
  await expect(student.getByRole('heading', { level: 1, name: 'Skill guidance' })).toBeVisible();
  await expect(region('Where you stand')).toContainText('nothing is known either way');
  const suggested = region('Suggested challenges');
  await expect(suggested).toContainText('not assessed yet');
  await expect(region('AI explanation')).toContainText('AI explanations aren’t available');
  await expect(region('AI explanation').getByRole('button')).toHaveCount(0);

  await student.setViewportSize({ width: 390, height: 844 });
  const overflow = await student.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  if (SHOTS) await student.screenshot({ path: `${SHOTS}/insights-390.png`, fullPage: true });
  await student.setViewportSize({ width: 1280, height: 720 });
  if (SHOTS) await student.screenshot({ path: `${SHOTS}/insights.png`, fullPage: true });

  await suggested.getByRole('link', { name: CHALLENGE.title }).click();
  await expect(student).toHaveURL(new RegExp(`/challenges/${CHALLENGE.slug}$`));
  await expect(student.getByRole('heading', { level: 1, name: CHALLENGE.title })).toBeVisible();
});

test('refuses to generate without a provider', async () => {
  const response = await api(student, 'POST', '/api/insights/me/analysis', {});
  expect(response.status()).toBe(503);
  expect((await response.json()).error.code).toBe('AI_UNAVAILABLE');
});
