/**
 * Shortlisting and comparison against the real stack with **no sandbox**: save from
 * discovery, private notes, side by side, removal, and another organization seeing
 * nothing. Evidence is written straight into the E2E database, as in candidates.spec.js.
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
const TOPIC = 'linear-data-structures';
const NAMES = ['E2E Shortlist Ada', 'E2E Shortlist Bela'];
const NOTE = 'E2E private note: ask about the stack challenge';

const students = [];
let employer;
let outsider;
let orgId;
let studentIds = [];
let topic;

const json = async (response) => {
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data;
};
const newPage = async (browser) => (await browser.newContext()).newPage();
const tab = (page, name) =>
  page.getByRole('navigation', { name: 'Organization' }).getByRole('link', { name });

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

async function signedIn(browser, email, url, options) {
  const page = await newPage(browser);
  await registerAndVerify(page, { email, ...options });
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(url);
  return page;
}

/** An approved organization (the review journey is in organizations.spec.js). */
async function approvedOrganization(browser, tag, name) {
  const email = uniqueEmail(tag);
  const page = await newPage(browser);
  await registerAndVerify(page, { email, role: 'Employer' });
  const id = await withDatabase(async (db) => {
    const user = await db.collection('users').findOne({ email });
    const { insertedId } = await db.collection('organizations').insertOne({
      name,
      slug: `${tag}-${Date.now()}`,
      status: 'ACTIVE',
      submittedAt: new Date(),
    });
    await db
      .collection('organizationmembers')
      .insertOne({ orgId: insertedId, userId: user._id, role: 'OWNER', createdAt: new Date() });
    return String(insertedId);
  });
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(/\/employer$/);
  return { page, id };
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(90_000);
  await resetRateLimits();
  const emails = NAMES.map((_, i) => uniqueEmail(`shortlist-student-${i}`));
  for (const [i, name] of NAMES.entries()) {
    const page = await signedIn(browser, emails[i], /\/student$/, { name });
    const visible = await api(page, 'PATCH', '/api/students/me/visibility', {
      discoverable: true,
    });
    expect(visible.ok()).toBe(true);
    students.push(page);
  }
  const skills = await json(await api(students[0], 'GET', '/api/skills?limit=50'));
  topic = skills.find((s) => s.slug === TOPIC);

  await withDatabase(async (db) => {
    const skill = await db.collection('skills').findOne({ slug: TOPIC });
    const none = { assessed: 0, passed: 0 };
    studentIds = [];
    for (const email of emails) {
      const { _id } = await db.collection('users').findOne({ email });
      studentIds.push(_id);
      await db.collection('skillevidences').insertOne({
        studentId: _id,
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
    }
  });

  ({ page: employer, id: orgId } = await approvedOrganization(
    browser,
    'shortlist-employer',
    'E2E Shortlist Hiring',
  ));
  ({ page: outsider } = await approvedOrganization(
    browser,
    'shortlist-outsider',
    'E2E Other Hiring',
  ));
});

/** Leave nothing discoverable behind for the journeys that run after this one. */
test.afterAll(async () => {
  await withDatabase(async (db) => {
    await db.collection('skillevidences').deleteMany({ studentId: { $in: studentIds } });
    await db
      .collection('studentprofiles')
      .updateMany({ userId: { $in: studentIds } }, { $set: { 'visibility.discoverable': false } });
  });
});

test('save from discovery, take notes, compare and remove', async () => {
  await tab(employer, 'Candidates').click();
  const box = employer.getByRole('checkbox', { name: topic.name });
  await box.click();
  await expect(box).toBeChecked();
  await employer.getByLabel('Minimum status, for every chosen skill').selectOption('ASSESSED');
  const results = employer.getByRole('list', { name: 'Candidates' });
  for (const name of NAMES) {
    await results.getByRole('button', { name: `Save ${name} to the shortlist` }).click();
    await expect(
      results.getByRole('button', { name: `Remove ${name} from the shortlist` }),
    ).toBeVisible();
  }
  await screenshots(employer, 'shortlist-discovery');

  await tab(employer, 'Shortlist').click();
  const saved = employer.getByRole('list', { name: 'Shortlisted candidates' });
  await expect(saved).toContainText(NAMES[0]);
  await expect(saved).toContainText(NAMES[1]);

  await saved.getByRole('button', { name: `Private notes about ${NAMES[0]} (0)` }).click();
  await saved.getByLabel(`New note about ${NAMES[0]}`).fill(NOTE);
  await saved.getByRole('button', { name: 'Add note' }).click();
  const notes = saved.getByRole('list', { name: `Notes about ${NAMES[0]}` });
  await expect(notes).toContainText(NOTE);
  await notes.getByRole('button', { name: /Edit note by/ }).click();
  const editor = notes.getByLabel('Edit note', { exact: true });
  await editor.fill(`${NOTE} (edited)`);
  await notes.getByRole('button', { name: 'Save changes' }).click();
  await expect(editor).toHaveCount(0);
  await expect(notes).toContainText('(edited)');
  await screenshots(employer, 'shortlist');

  for (const name of NAMES) {
    const choice = saved.getByRole('checkbox', { name: `Compare ${name}` });
    await choice.click();
    await expect(choice).toBeChecked();
  }
  await employer.getByRole('link', { name: 'Compare candidates' }).click();
  const table = employer.getByRole('table');
  for (const name of NAMES) await expect(table).toContainText(name);
  await expect(table).toContainText('Assessed');
  await expect(table).toContainText('0 of 1');
  await screenshots(employer, 'shortlist-compare');

  // Back keeps the selection.
  await employer.getByRole('link', { name: 'Back to shortlist' }).click();
  for (const name of NAMES) {
    await expect(saved.getByRole('checkbox', { name: `Compare ${name}` })).toBeChecked();
  }

  // The student sees nothing of it.
  const profile = await api(students[0], 'GET', '/api/students/me/profile');
  expect(await profile.text()).not.toContain(NOTE);

  employer.once('dialog', (dialog) => dialog.accept());
  await saved.getByRole('button', { name: `Remove ${NAMES[1]} from the shortlist` }).click();
  await expect(saved).not.toContainText(NAMES[1]);
  await employer.reload();
  await expect(saved).toContainText(NAMES[0]);
  await expect(saved).not.toContainText(NAMES[1]);
});

test('another organization, students and anonymous visitors get nothing', async ({ browser }) => {
  const list = `/api/organizations/${orgId}/saved-candidates`;
  const notes = `/api/organizations/${orgId}/candidates/${studentIds[0]}/notes`;
  expect((await api(employer, 'GET', notes)).status()).toBe(200);

  await tab(outsider, 'Shortlist').click();
  await expect(outsider.getByText('Nobody is on the shortlist yet.')).toBeVisible();
  for (const path of [list, notes]) {
    expect((await api(outsider, 'GET', path)).status(), path).toBe(404);
    expect((await api(students[0], 'GET', path)).status(), path).toBe(403);
  }
  expect((await api(outsider, 'POST', notes, { body: 'x' })).status()).toBe(404);
  const anonymous = await newPage(browser);
  expect((await api(anonymous, 'GET', list)).status()).toBe(401);

  // A candidate who hides is no longer named, and their notes can't be read.
  const hidden = await api(students[0], 'PATCH', '/api/students/me/visibility', {
    discoverable: false,
  });
  expect(hidden.ok()).toBe(true);
  await tab(employer, 'Shortlist').click();
  await employer.reload();
  await expect(employer.getByText('No longer available')).toBeVisible();
  await expect(employer.locator('body')).not.toContainText(NAMES[0]);
  expect((await api(employer, 'GET', notes)).status()).toBe(404);
});
