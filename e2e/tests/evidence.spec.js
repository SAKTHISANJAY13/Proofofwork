/**
 * Evidence, end to end, with the real stack and the real sandbox: claim, submit,
 * grading, the profile, repeats, the fourth challenge, an employer, hiding,
 * archiving and deletion.
 *
 * It runs after evaluation.spec.js on the same database, so it uses a topic no other
 * journey publishes to.
 */
/* global document */ // used inside page.evaluate
import { randomUUID } from 'node:crypto';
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
test.setTimeout(240_000);

const SHOTS = process.env.E2E_SHOTS;
const SECRET = 'e2eEvidenceSECRET';
const SOURCE = 'e2eEvidenceSOURCE';
const HIDDEN = '777123 100';
const TOPIC = 'dynamic-programming';
const solution = (marker) =>
  `// ${marker}\n#include <iostream>\nint main() { long long a, b; std::cin >> a >> b; std::cout << a + b; }\n`;

let admin;
let student;
let employer;
let studentEmail;
let skill;
const employerBodies = [];
const challenges = [];

const json = async (response) => (await response.json()).data;
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

async function fitsPhone(page, name) {
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, name).toBeLessThanOrEqual(0);
  await shot(page, `${name}-390`);
  await page.setViewportSize({ width: 1280, height: 720 });
}

async function newPage(browser) {
  const page = await (await browser.newContext()).newPage();
  return page;
}

/** Create, publish and validate a challenge, as an administrator. */
async function publish(number, difficulty) {
  const slug = `e2e-evidence-${number}`;
  const topics = await json(await api(admin, 'GET', '/api/skills?kind=TOPIC&limit=50'));
  let challenge = await json(
    await api(admin, 'POST', '/api/admin/challenges', {
      title: `E2E Evidence ${number}`,
      slug,
      difficulty,
      topicIds: [topics.find((t) => t.slug === TOPIC).id],
      statement: 'Print the sum of two integers.',
      inputFormat: 'Two integers.',
      outputFormat: 'Their sum.',
      constraints: 'Small.',
      limits: { timeLimitMs: 500, memoryLimitMb: 64 },
      referenceSolution: { language: 'cpp17', sourceCode: solution(SECRET) },
    }),
  );
  const base = `/api/admin/challenges/${challenge.id}`;
  for (const [visibility, input, expectedOutput] of [
    ['PUBLIC', '1 2\n', '3\n'],
    ['HIDDEN', `${HIDDEN}\n`, '777223\n'],
  ]) {
    challenge = await json(
      await api(admin, 'POST', `${base}/draft/tests`, {
        revision: challenge.revision,
        visibility,
        input,
        expectedOutput,
      }),
    );
  }
  await json(await api(admin, 'POST', `${base}/publish`, { revision: challenge.revision }));
  expect((await api(admin, 'POST', `${base}/versions/1/validate`, {})).ok()).toBe(true);
  await expect
    .poll(
      () =>
        withDatabase(async (db) => {
          const stored = await db.collection('challenges').findOne({ slug });
          const version = await db
            .collection('challengeversions')
            .findOne({ _id: stored.currentVersionId });
          return Boolean(version.validatedAt);
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
  challenges.push({ id: challenge.id, slug });
}

/** Submit as the student and wait for the verdict. */
async function solve(slug) {
  const response = await api(student, 'POST', '/api/submissions', {
    challenge: slug,
    version: 1,
    language: 'cpp17',
    sourceCode: solution(SOURCE),
    requestId: randomUUID(),
  });
  expect(response.status()).toBe(202);
  const { id } = await json(response);
  await expect
    .poll(
      async () => (await json(await api(student, 'GET', `/api/submissions/${id}/status`))).verdict,
      {
        timeout: 60_000,
      },
    )
    .toBe('ACCEPTED');
}

const entry = async () =>
  (await json(await api(student, 'GET', '/api/evidence/me'))).skills.find(
    (s) => s.skill.slug === TOPIC,
  );

/** Wait until the worker has counted everything. */
async function counted(expected) {
  await expect
    .poll(async () => {
      const found = await entry();
      return { status: found?.status, passed: found?.evidence?.passed ?? 0 };
    })
    .toEqual(expected);
}

test.beforeAll(async ({ browser }) => {
  const email = uniqueEmail('evidence-admin');
  createAdmin(email);
  admin = await newPage(browser);
  await admin.goto('/login');
  await signIn(admin, email);
  await expect(admin).toHaveURL(/\/admin$/);

  student = await newPage(browser);
  studentEmail = uniqueEmail('evidence-student');
  await registerAndVerify(student, { email: studentEmail, name: 'E2E Evidence Student' });
  await student.goto('/login');
  await signIn(student, studentEmail);
  await expect(student).toHaveURL(/\/student$/);
  const skills = await json(await api(student, 'GET', '/api/skills?kind=TOPIC&limit=50'));
  skill = skills.find((s) => s.slug === TOPIC);
  expect(
    (await api(student, 'POST', '/api/students/me/skills', { skillId: skill.id })).status(),
  ).toBe(201);

  employer = await newPage(browser);
  employer.context().on('response', async (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/')) {
      employerBodies.push(await response.text().catch(() => ''));
    }
  });
  const employerEmail = uniqueEmail('evidence-employer');
  await registerAndVerify(employer, { email: employerEmail, role: 'Employer' });
  // An approved organization (the review journey is in organizations.spec.js).
  await withDatabase(async (db) => {
    const user = await db.collection('users').findOne({ email: employerEmail });
    const { insertedId } = await db.collection('organizations').insertOne({
      name: 'E2E Hiring',
      slug: `e2e-hiring-${Date.now()}`,
      status: 'ACTIVE',
      submittedAt: new Date(),
    });
    await db
      .collection('organizationmembers')
      .insertOne({ orgId: insertedId, userId: user._id, role: 'OWNER', createdAt: new Date() });
  });
  await employer.goto('/login');
  await signIn(employer, employerEmail);
  await expect(employer).toHaveURL(/\/employer$/);
});

test('three passes of three available challenges are Partially demonstrated', async () => {
  await publish(1, 'EASY');
  await publish(2, 'EASY');
  await publish(3, 'MEDIUM');
  expect(await entry()).toMatchObject({ status: 'CLAIMED', available: 3 });

  for (const { slug } of challenges) await solve(slug);
  await counted({ status: 'PARTIALLY_DEMONSTRATED', passed: 3 });

  await resetRateLimits();
  await solve(challenges[0].slug); // a repeat counts nothing more
  await expect
    .poll(
      async () => (await json(await api(student, 'GET', '/api/evidence/me'))).calculation.pending,
    )
    .toBe(false);
  await counted({ status: 'PARTIALLY_DEMONSTRATED', passed: 3 });

  await student.goto('/student/profile');
  await expect(student.getByText("can't be Demonstrated", { exact: false })).toBeVisible();
  await shot(student, 'profile-partial');

  await student.goto('/student');
  const overview = student.getByRole('region', { name: 'Overview' });
  const passed = overview.locator('dl > div').filter({ hasText: 'Challenges passed' });
  await expect(passed.locator('dd')).toHaveText('3');
  const evidence = student.getByRole('region', { name: 'Skill evidence' });
  await expect(evidence.getByRole('listitem').filter({ hasText: skill.name })).toContainText(
    'You have passed 3 unique challenges.',
  );
  await expect(student.getByRole('list', { name: 'Recent submissions' })).toContainText('Accepted');
  await shot(student, 'dashboard-graded');
  await fitsPhone(student, 'dashboard-graded');
});

test('a fourth challenge makes it Demonstrated without submitting again', async () => {
  await publish(4, 'EASY');
  await student.goto('/student/profile');
  await student.getByRole('link', { name: `View evidence for ${skill.name}` }).click();
  await expect(student.getByRole('heading', { level: 1, name: skill.name })).toBeVisible();
  await expect(student.getByText('Demonstrated', { exact: true })).toBeVisible();
  const list = student.getByRole('list', { name: 'Assessed challenges' });
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await expect(list).toContainText('2 attempts');
  await shot(student, 'evidence-demonstrated');
  await fitsPhone(student, 'evidence');
  await student.goto('/student/profile');
  await fitsPhone(student, 'profile');
});

test('an employer finds the student only while discoverable, and sees passes only', async () => {
  await employer.goto('/employer/candidates');
  const box = employer.getByRole('checkbox', { name: skill.name });
  // The choice is kept in the address, so the box follows a moment after the click.
  await box.click();
  await expect(box).toBeChecked();
  await expect(
    employer.getByText('No discoverable students match', { exact: false }),
  ).toBeVisible();

  expect(
    (await api(student, 'PATCH', '/api/students/me/visibility', { discoverable: true })).ok(),
  ).toBe(true);
  await employer.reload();
  await employer.getByRole('link', { name: 'E2E Evidence Student' }).click();
  await expect(employer.getByRole('region', { name: 'Skills' })).toBeVisible();
  // Their language and core-area skills count the same work.
  await expect(employer.getByRole('listitem').filter({ hasText: skill.name })).toContainText(
    '3 of 3 assessed challenges passed',
  );
  await button(employer, `Show passed challenges for ${skill.name}`).click();
  await expect(
    employer.getByRole('list', { name: 'Passed challenges' }).getByRole('listitem'),
  ).toHaveCount(3);
  await shot(employer, 'candidate');
  await fitsPhone(employer, 'candidate');

  await api(student, 'PATCH', '/api/students/me/visibility', { discoverable: false });
  await employer.reload();
  await expect(
    employer.getByText('This candidate is not available.', { exact: false }),
  ).toBeVisible();

  const seen = employerBodies.join('\n');
  for (const marker of [SECRET, SOURCE, HIDDEN, studentEmail]) expect(seen).not.toContain(marker);
  expect(seen).not.toMatch(/submissionId|evaluationId|testCaseId|compileOutput/);
});

test('archiving warns the administrator and lowers the status, keeping the passes', async () => {
  let question = '';
  admin.once('dialog', (dialog) => {
    question = dialog.message();
    dialog.accept();
  });
  await admin.goto(`/admin/challenges/${challenges[3].id}`);
  await button(admin, 'Archive').click();
  await expect(admin.getByText('The challenge is archived.')).toBeVisible();
  expect(question).toContain(`${skill.name} would have fewer than 4 available`);
  await counted({ status: 'PARTIALLY_DEMONSTRATED', passed: 3 });

  await admin.goto('/admin/evidence');
  await expect(admin.getByText('Students with results')).toBeVisible();
  admin.once('dialog', (dialog) => dialog.accept());
  await button(admin, 'Recalculate all').click();
  await expect(admin.getByText(/^Requested\./)).toBeVisible();
  // The worker does it in batches (Phase 13).
  await expect
    .poll(
      async () => {
        await button(admin, 'Refresh').click();
        return admin.getByText(/rebuild finished/).count();
      },
      { timeout: 20_000, intervals: [1_000] },
    )
    .toBe(1);
  await shot(admin, 'admin-evidence');
  await fitsPhone(admin, 'admin-evidence');
  await counted({ status: 'PARTIALLY_DEMONSTRATED', passed: 3 });
});

test('deleting the account leaves no evidence behind', async () => {
  const countFor = () =>
    withDatabase(async (db) => {
      const user = await db.collection('users').findOne({ email: studentEmail });
      if (!user) return null;
      const where = { studentId: user._id };
      return [
        (await db.collection('skillevidences').countDocuments(where)) > 0,
        await db.collection('evidencestates').countDocuments(where),
      ];
    });
  expect(await countFor()).toEqual([true, 1]);
  const response = await api(student, 'DELETE', '/api/users/me', {
    password: PASSWORD,
    confirm: 'DELETE',
  });
  expect(response.status()).toBe(204);
  await student.waitForTimeout(2000); // nothing recreates it
  const left = await withDatabase(async (db) => ({
    evidence: await db.collection('skillevidences').countDocuments(),
    states: await db.collection('evidencestates').countDocuments(),
  }));
  expect(left).toEqual({ evidence: 0, states: 0 });
});
