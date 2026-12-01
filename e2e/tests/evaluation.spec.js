/**
 * Grading, end to end, with the real stack and the real sandbox: validating a
 * challenge, submitting, every verdict, what is shown and what never is.
 *
 *   npm run sandbox:up && npm run sandbox:build && npm run test:e2e:exec
 */
/* global document */ // used inside page.evaluate
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { E2E } from '../config.js';
import {
  PASSWORD,
  api,
  createAdmin,
  emailLink,
  resetRateLimits,
  signIn,
  uniqueEmail,
  withDatabase,
} from './helpers.js';

test.describe.configure({ mode: 'serial' });
test.beforeEach(resetRateLimits);
test.setTimeout(120_000);

/** In hidden test data and the reference solution: only an administrator sees them. */
const HIDDEN_INPUT = '918273 645';
const HIDDEN_OUTPUT = '918918';
const SECRET = 'e2eExecSECRET';
/** In students' code. */
const SOURCE = 'e2eExecSOURCE';
/** Set to a folder to keep screenshots for looking over. */
const SHOTS = process.env.E2E_SHOTS;

const CHALLENGE = { title: 'E2E Graded Sum', slug: 'e2e-graded-sum' };
const BROKEN = { title: 'E2E Broken Sum', slug: 'e2e-broken-sum' };

const program = (body, label = 'solution') =>
  `// ${SOURCE} ${label}\n#include <bits/stdc++.h>\nusing namespace std;\n` +
  `int main() {\n  long long a, b;\n  cin >> a >> b;\n  ${body}\n}\n`;

const PROGRAMS = {
  Accepted: program('cout << a + b << "\\n";'),
  'Wrong answer': program('cout << (a > 1000 ? 0 : a + b) << "\\n";'),
  'Compilation error': program('cout << total;'),
  'Time limit exceeded': program(
    'if (a > 1000) { volatile long x = 0; while (true) x = x + 1; }\n  cout << a + b;',
  ),
  'Runtime error': program('if (a < 10) return 3;\n  cout << a + b;'),
  'Memory limit exceeded': program(
    'vector<vector<char>> all;\n  if (a > 1000) while (true) all.emplace_back(1 << 22, 1);\n  cout << a + b;',
  ),
};

const bodies = [];
let admin;
let student;
let studentEmail;
const ids = {};

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const editor = (page) => page.getByRole('textbox', { name: 'Source code' });
const status = (page) => page.getByRole('region', { name: 'Status' });
const result = (page) => page.getByRole('region', { name: 'Result' });
const json = async (response) => (await response.json()).data;

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

async function fits(page, name) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, name).toBeLessThanOrEqual(0);
}

async function newPage(browser) {
  const context = await browser.newContext();
  context.on('page', (page) => page.on('dialog', (dialog) => dialog.accept()));
  return context.newPage();
}

async function publish({ title, slug }, solution) {
  const topics = await json(await api(admin, 'GET', '/api/skills?kind=TOPIC&limit=50'));
  let challenge = await json(
    await api(admin, 'POST', '/api/admin/challenges', {
      title,
      slug,
      difficulty: 'EASY',
      topicIds: [topics.find((t) => t.slug === 'strings').id],
      statement: 'Print the sum of two integers.',
      inputFormat: 'Two integers.',
      outputFormat: 'Their sum.',
      constraints: 'Small.',
      limits: { timeLimitMs: 500, memoryLimitMb: 64 },
      referenceSolution: { language: 'cpp17', sourceCode: solution },
    }),
  );
  const base = `/api/admin/challenges/${challenge.id}`;
  for (const [visibility, input, expectedOutput] of [
    ['PUBLIC', '1 2\n', '3\n'],
    ['HIDDEN', `${HIDDEN_INPUT}\n`, `${HIDDEN_OUTPUT}\n`],
    ['HIDDEN', '-4 4\n', '0\n'],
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
  return json(await api(admin, 'POST', `${base}/publish`, { revision: challenge.revision }));
}

test.beforeAll(async ({ browser }) => {
  const email = uniqueEmail('exec-admin');
  createAdmin(email);
  admin = await newPage(browser);
  await admin.goto('/login');
  await signIn(admin, email);
  await expect(admin).toHaveURL(/\/admin$/);

  student = await newPage(browser);
  student.context().on('response', async (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/')) {
      bodies.push(await response.text().catch(() => ''));
    }
  });
  studentEmail = uniqueEmail('exec-student');
  await student.goto('/register');
  await student.getByLabel('Full name').fill('E2E Grader');
  await student.getByLabel('Email').fill(studentEmail);
  await student.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await button(student, 'Create account').click();
  await student.goto(await emailLink(studentEmail, '/verify-email'));
  await expect(student.getByRole('heading', { name: 'Email verified' })).toBeVisible();
  await student.goto('/login');
  await signIn(student, studentEmail);
  await expect(student).toHaveURL(/\/student$/);
});

test('an administrator sees a published solution pass in the sandbox', async () => {
  const challenge = await publish(
    CHALLENGE,
    `// ${SECRET}\n#include <iostream>\nint main() { long long a, b; std::cin >> a >> b; std::cout << a + b; }\n`,
  );
  ids.challenge = challenge.id;
  await admin.goto(`/admin/challenges/${challenge.id}`);
  const section = admin.getByRole('region', { name: 'Validation of version 1' });
  await section.getByRole('button', { name: /^Check (now|again)$/ }).click();
  await expect(section.getByText('Check requested')).toBeVisible();
  await expect(async () => {
    await section.getByRole('button', { name: 'Refresh' }).click();
    await expect(section).toContainText('The last check passed.', { timeout: 2000 });
  }).toPass({ timeout: 60_000 });
  await expect(section).toContainText('Submissions are graded against it.');
  await expect(section).toContainText('GNU g++ 14.2.0');
  await expect(section.getByRole('listitem')).toHaveCount(3);
  await shot(admin, 'admin-validation-passed');
});

/** Submit from the challenge page and open the submission. */
async function submit(slug, source) {
  await student.goto(`/challenges/${slug}`);
  await editor(student).fill(source);
  await button(student, 'Submit version 1').click();
  await expect(student.getByText('Submission saved')).toBeVisible();
  await student.getByRole('link', { name: 'View your submission' }).click();
  await expect(
    heading(student, slug === BROKEN.slug ? BROKEN.title : CHALLENGE.title),
  ).toBeVisible();
  return new URL(student.url()).pathname.split('/')[2];
}

test('an accepted solution: the open page follows it to the result', async () => {
  await student.goto(`/challenges/${CHALLENGE.slug}`);
  await expect(student.getByText('Stack up to 64 MB')).toBeVisible();
  ids.Accepted = await submit(CHALLENGE.slug, PROGRAMS.Accepted);
  // No reload: the page polls and then loads the result.
  await expect(status(student)).toContainText('Accepted', { timeout: 60_000 });
  await expect(result(student)).toContainText('3 of 3 tests passed');
  await expect(result(student)).toContainText('Hidden tests: 2 of 2 passed');
  await expect(student.getByLabel('Output for example 1')).toBeHidden();
  // Opened from the keyboard.
  await student.getByText('Your output for example 1').press('Enter');
  await expect(student.getByLabel('Output for example 1')).toContainText('3');
  await shot(student, 'result-accepted');

  await student.reload();
  await expect(status(student)).toContainText('Accepted');
  await expect(result(student)).toContainText('3 of 3 tests passed');
});

for (const [verdict, check] of [
  [
    'Wrong answer',
    async () => {
      await expect(result(student)).toContainText('2 of 3 tests passed');
      await expect(result(student)).toContainText('The first failure was on a hidden test.');
    },
  ],
  [
    'Compilation error',
    async () => {
      await expect(student.getByLabel('Compiler messages')).toContainText(
        "'total' was not declared",
      );
      await expect(result(student)).toContainText('0 of 3 tests passed');
    },
  ],
  ['Time limit exceeded', async () => expect(result(student)).toContainText('2 of 3 tests passed')],
  ['Runtime error', async () => expect(result(student)).toContainText('exit code 3 instead of 0')],
  [
    'Memory limit exceeded',
    async () => expect(result(student)).toContainText('2 of 3 tests passed'),
  ],
]) {
  test(`reaches “${verdict}” and explains it`, async () => {
    ids[verdict] = await submit(CHALLENGE.slug, PROGRAMS[verdict]);
    await expect(status(student)).toContainText(verdict, { timeout: 60_000 });
    await check();
    await shot(student, `result-${verdict.toLowerCase().replaceAll(' ', '-')}`);
  });
}

test('history shows every verdict, and the pages fit a phone', async () => {
  await resetRateLimits();
  await student.goto('/submissions');
  const list = student.getByRole('list', { name: 'Submissions' });
  await expect(list.getByRole('listitem')).toHaveCount(6);
  for (const verdict of Object.keys(PROGRAMS)) await expect(list).toContainText(verdict);
  await expect(list).toContainText('3 of 3 tests passed');
  await shot(student, 'history');

  await student.setViewportSize({ width: 390, height: 844 });
  await fits(student, 'history');
  await shot(student, 'history-390');
  for (const verdict of Object.keys(PROGRAMS)) {
    await student.goto(`/submissions/${ids[verdict]}`);
    await expect(result(student)).toContainText('tests passed');
    await fits(student, verdict);
    await shot(student, `result-390-${verdict.toLowerCase().replaceAll(' ', '-')}`);
  }
  await student.goto(`/challenges/${CHALLENGE.slug}`);
  await fits(student, 'challenge');
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.goto(`/admin/challenges/${ids.challenge}`);
  await expect(admin.getByRole('region', { name: 'Validation of version 1' })).toContainText(
    'passed',
  );
  await fits(admin, 'admin challenge');
  await shot(admin, 'admin-390');
  await admin.setViewportSize({ width: 1280, height: 720 });
  await student.setViewportSize({ width: 1280, height: 720 });
});

test('a solution that doesn’t compile keeps submissions waiting and says why', async () => {
  const broken = await publish(BROKEN, `// ${SECRET}\nint main() { return missing; }\n`);
  ids.waiting = await submit(BROKEN.slug, PROGRAMS.Accepted);
  await admin.goto(`/admin/challenges/${broken.id}`);
  const section = admin.getByRole('region', { name: 'Validation of version 1' });
  await section.getByRole('button', { name: /^Check (now|again)$/ }).click();
  await expect(async () => {
    await section.getByRole('button', { name: 'Refresh' }).click();
    await expect(section).toContainText('didn’t compile with GNU g++', { timeout: 2000 });
  }).toPass({ timeout: 60_000 });
  await expect(section.getByLabel('Compiler messages')).toContainText('missing');
  await shot(admin, 'admin-validation-failed');

  await student.goto(`/submissions/${ids.waiting}`);
  await expect(status(student)).toContainText('Queued');
  await student.waitForTimeout(5000);
  await expect(status(student)).toContainText('Queued');
  const record = await withDatabase((db) =>
    db.collection('submissions').findOne({ challengeSlug: BROKEN.slug }),
  );
  expect(record).toMatchObject({ state: 'QUEUED', claims: 0 });
});

test('nothing hidden reached the student, and no code or test data reached a log', async () => {
  const seen = bodies.join('\n');
  expect(seen).toContain('Wrong answer'.toUpperCase().replace(' ', '_'));
  for (const marker of [HIDDEN_INPUT, HIDDEN_OUTPUT, SECRET]) {
    expect(seen, marker).not.toContain(marker);
  }
  expect(seen).not.toMatch(/testCaseId|imageId|sha256:|workerId|runsc|docker/i);

  const log = await readFile(fileURLToPath(E2E.workerLog), 'utf8');
  expect(log).toContain('Submission evaluated');
  for (const marker of [HIDDEN_INPUT, HIDDEN_OUTPUT, SECRET, SOURCE, 'docker.sock']) {
    expect(log, marker).not.toContain(marker);
  }
});

test('deleting the account removes submissions and results', async () => {
  const countFor = () =>
    withDatabase(async (db) => {
      const user = await db.collection('users').findOne({ email: studentEmail });
      return user
        ? {
            submissions: await db.collection('submissions').countDocuments({ studentId: user._id }),
            evaluations: await db.collection('evaluations').countDocuments({ studentId: user._id }),
          }
        : null;
    });
  expect(await countFor()).toEqual({ submissions: 7, evaluations: 6 });
  const response = await api(student, 'DELETE', '/api/users/me', {
    password: PASSWORD,
    confirm: 'DELETE',
  });
  expect(response.status()).toBe(204);
  expect(await countFor()).toBeNull();
  const left = await withDatabase(async (db) => ({
    submissions: await db.collection('submissions').countDocuments(),
    evaluations: await db.collection('evaluations').countDocuments(),
  }));
  expect(left).toEqual({ submissions: 0, evaluations: 0 });
});
