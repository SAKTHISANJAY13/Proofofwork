/**
 * Employer discovery against the real stack with **no sandbox**: filters, the result,
 * the candidate page, the way back, hiding, and who is kept out. The student's
 * evidence is written straight into the E2E database; evidence that comes from real
 * grading is covered in evidence.spec.js.
 */
/* global document */ // used inside page.evaluate
import { ACTIVE_RULES_VERSION } from '@proofwork/shared/evidence';
import { expect, test } from '@playwright/test';
import {
  api,
  registerAndVerify,
  resetRateLimits,
  signIn,
  uniqueEmail,
  withDatabase,
} from './helpers.js';

test.describe.configure({ mode: 'serial' });
test.beforeEach(resetRateLimits);

const SHOTS = process.env.E2E_SHOTS;
const NAME = 'E2E Discovery Student';
const TOPIC = 'two-pointers-sliding-window';

let student;
let employer;
let studentEmail;
let studentId;
let topic;

const json = async (response) => {
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data;
};
const newPage = async (browser) => (await browser.newContext()).newPage();
const discoverable = (value) =>
  api(student, 'PATCH', '/api/students/me/visibility', { discoverable: value });

async function screenshots(page, name) {
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, name).toBeLessThanOrEqual(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-390.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test.beforeAll(async ({ browser }) => {
  student = await newPage(browser);
  studentEmail = uniqueEmail('discovery-student');
  await registerAndVerify(student, { email: studentEmail, name: NAME });
  await student.goto('/login');
  await signIn(student, studentEmail);
  await expect(student).toHaveURL(/\/student$/);

  const skills = await json(await api(student, 'GET', '/api/skills?limit=50'));
  topic = skills.find((s) => s.slug === TOPIC);
  const git = skills.find((s) => s.slug === 'git');
  expect(
    (await api(student, 'POST', '/api/students/me/skills', { skillId: git.id })).status(),
  ).toBe(201);
  expect((await discoverable(true)).ok()).toBe(true);

  employer = await newPage(browser);
  const employerEmail = uniqueEmail('discovery-employer');
  await registerAndVerify(employer, { email: employerEmail, role: 'Employer' });

  await withDatabase(async (db) => {
    const users = db.collection('users');
    const user = await users.findOne({ email: employerEmail });
    // An approved organization (the review journey is in organizations.spec.js).
    const { insertedId } = await db.collection('organizations').insertOne({
      name: 'E2E Discovery Hiring',
      slug: `e2e-discovery-${Date.now()}`,
      status: 'ACTIVE',
      submittedAt: new Date(),
    });
    await db
      .collection('organizationmembers')
      .insertOne({ orgId: insertedId, userId: user._id, role: 'OWNER', createdAt: new Date() });

    studentId = (await users.findOne({ email: studentEmail }))._id;
    const skill = await db.collection('skills').findOne({ slug: TOPIC });
    const none = { assessed: 0, passed: 0 };
    // Attempted one challenge, passed none: ASSESSED.
    await db.collection('skillevidences').insertOne({
      studentId,
      skillId: skill._id,
      rulesVersion: ACTIVE_RULES_VERSION,
      uniqueAssessed: 1,
      uniquePassed: 0,
      passedMediumOrHard: 0,
      byDifficulty: { EASY: { assessed: 1, passed: 0 }, MEDIUM: none, HARD: none },
      level: 1,
      lastAssessedAt: new Date(),
      countsMetAt: null,
      contributions: [],
      computedAt: new Date(),
    });
  });

  await employer.goto('/login');
  await signIn(employer, employerEmail);
  await expect(employer).toHaveURL(/\/employer$/);
});

/** Leave no invented evidence for the journeys that run after this one. */
test.afterAll(async () => {
  await withDatabase((db) => db.collection('skillevidences').deleteMany({ studentId }));
});

test('an employer filters, opens a candidate and comes back to the same search', async () => {
  await employer
    .getByRole('navigation', { name: 'Organization' })
    .getByRole('link', { name: 'Candidates' })
    .click();
  await expect(employer.getByRole('heading', { name: 'Find candidates' })).toBeVisible();
  await expect(employer.getByText('Choose a skill to see candidates.')).toBeVisible();

  const box = employer.getByRole('checkbox', { name: topic.name });
  await box.click();
  await expect(box).toBeChecked();
  // Demonstrated is the default, and this student has only attempted.
  await expect(
    employer.getByText('No discoverable students match', { exact: false }),
  ).toBeVisible();

  await employer.getByLabel('Minimum status, for every chosen skill').selectOption('ASSESSED');
  await expect(employer).toHaveURL(new RegExp(`skill=${TOPIC}&status=ASSESSED$`));
  const results = employer.getByRole('list', { name: 'Candidates' });
  await expect(results).toContainText(NAME);
  await expect(results).toContainText('Assessed');
  await expect(results).toContainText('0 challenges passed');
  await expect(results).not.toContainText(studentEmail);
  await screenshots(employer, 'discovery');

  // The whole card opens the candidate.
  await results.getByRole('listitem').first().click();
  const skills = employer.getByRole('region', { name: 'Skills' });
  await expect(skills.getByRole('heading', { name: 'Claimed only, not verified' })).toBeVisible();
  await expect(skills).toContainText('0 of 1 assessed challenges passed');
  await skills.getByText('What Demonstrated requires').click();
  await expect(skills).toContainText('Pass at least 3 different challenges');
  await expect(employer.locator('body')).not.toContainText(studentEmail);
  await screenshots(employer, 'discovery-candidate');

  await employer.getByRole('link', { name: 'Back to search' }).click();
  await expect(employer).toHaveURL(new RegExp(`skill=${TOPIC}&status=ASSESSED$`));
  await expect(results).toContainText(NAME);

  // Hidden means gone, from the list and from the page.
  expect((await discoverable(false)).ok()).toBe(true);
  await employer.reload();
  await expect(
    employer.getByText('No discoverable students match', { exact: false }),
  ).toBeVisible();
  await employer.goto(`/employer/candidates/${studentId}`);
  await expect(
    employer.getByText('This candidate is not available.', { exact: false }),
  ).toBeVisible();

  await employer.getByRole('link', { name: 'Back to search' }).first().click();
  await expect(employer.getByText('Choose a skill to see candidates.')).toBeVisible();
});

test('students and anonymous visitors are refused', async ({ browser }) => {
  const search = `/api/candidates?skill=${TOPIC}&status=ASSESSED`;
  expect((await api(student, 'GET', search)).status()).toBe(403);
  await student.goto('/employer/candidates');
  await expect(student).not.toHaveURL(/\/employer/);

  const anonymous = await newPage(browser);
  await anonymous.goto('/employer/candidates');
  await expect(anonymous).toHaveURL(/\/login/);
  expect((await api(anonymous, 'GET', search)).status()).toBe(401);
});
