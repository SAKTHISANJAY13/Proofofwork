/**
 * Phase 6 journeys against the real stack: writing, publishing, versioning and
 * archiving challenges; browsing them; and keeping hidden data hidden.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { E2E } from '../config.js';
import {
  api,
  createAdmin,
  registerAndVerify,
  resetRateLimits,
  signIn,
  uniqueEmail,
  withDatabase,
} from './helpers.js';

// One story: each test continues from the challenges the earlier ones made.
test.describe.configure({ mode: 'serial' });
test.beforeEach(resetRateLimits);

/** Planted in what no one but an administrator may ever receive. */
const HIDDEN = 'e2eHIDDEN';
const SECRET = 'e2eSECRET';
const DRAFT = 'e2eDRAFT';
const NEVER = [HIDDEN, SECRET, DRAFT];

const MAIN = { title: 'E2E Sum Two', slug: 'e2e-sum-two' };
const NEXT_TITLE = 'E2E Sum Two, revised';
const OTHER = { title: 'E2E Reverse Words', slug: 'e2e-reverse-words' };
const UNPUBLISHED = { title: `E2E Unfinished ${DRAFT}`, slug: 'e2e-unfinished' };

/** Challenge requests the app itself made successfully, ids replaced by names. */
const succeeded = new Set();
/** Every API body received by someone who isn't an administrator. */
const outsiderBodies = [];

const shape = (pathname) =>
  pathname
    .replace(/[a-f0-9]{24}/g, ':id')
    .replace(/\/versions\/\d+/, '/versions/:n')
    .replace(/^\/api\/challenges\/[a-z0-9-]+$/, '/api/challenges/:slug');

/** A separate browser (its own cookies) that accepts confirmation dialogs. */
async function newPerson(browser, { outsider = false } = {}) {
  const context = await browser.newContext();
  context.on('response', async (response) => {
    const { pathname } = new URL(response.url());
    if (!pathname.startsWith('/api/')) return;
    if (response.status() < 300) {
      succeeded.add(`${response.request().method()} ${shape(pathname)}`);
    }
    if (outsider) outsiderBodies.push(await response.text().catch(() => ''));
  });
  context.on('page', (page) => page.on('dialog', (dialog) => dialog.accept()));
  return context.newPage();
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const link = (page, name) => page.getByRole('link', { name, exact: true });
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const field = (page, label) => page.getByLabel(label, { exact: true });
const rows = (page) => page.getByRole('list', { name: 'Challenges' }).getByRole('listitem');
const testRows = (page) => page.getByRole('list', { name: 'Test cases' }).getByRole('listitem');

/** The filter boxes follow the address, so click and then wait for the state. */
async function tick(page, name, checked = true) {
  const box = page.getByRole('checkbox', { name });
  await box.click();
  await expect(box).toBeChecked({ checked });
}

async function signedInAdmin(browser) {
  const email = uniqueEmail('challenge-admin');
  createAdmin(email);
  const page = await newPerson(browser);
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(/\/admin$/);
  return page;
}

async function signedIn(browser, role) {
  const page = await newPerson(browser, { outsider: true });
  const email = uniqueEmail(`challenge-${role.toLowerCase()}`);
  await registerAndVerify(page, { email, role, name: `E2E ${role}` });
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(role === 'Student' ? /\/student$/ : /\/employer$/);
  return page;
}

/** A response read by someone who isn't an administrator, for the final check. */
async function outsiderRequest(page, method, path, data) {
  const response = await api(page, method, path, data);
  outsiderBodies.push(await response.text());
  return response;
}

const json = async (response) => (await response.json()).data;

/** Set up a challenge through the API, for journeys that are about something else. */
async function createByApi(admin, { title, slug, difficulty, topic, publish }) {
  const topics = await json(await api(admin, 'GET', '/api/skills?kind=TOPIC&limit=50'));
  let challenge = await json(
    await api(admin, 'POST', '/api/admin/challenges', {
      title,
      slug,
      difficulty,
      topicIds: [topics.find((t) => t.slug === topic).id],
      statement: 'Print the words in reverse order.',
      inputFormat: 'One line.',
      outputFormat: 'One line.',
      constraints: 'At most 100 words.',
    }),
  );
  const base = `/api/admin/challenges/${challenge.id}`;
  for (const [visibility, input] of [
    ['PUBLIC', publish ? 'a b\n' : `${DRAFT} public\n`],
    ['HIDDEN', `${HIDDEN} ${slug}\n`],
  ]) {
    challenge = await json(
      await api(admin, 'POST', `${base}/draft/tests`, {
        revision: challenge.revision,
        visibility,
        input,
        expectedOutput: 'b a\n',
      }),
    );
  }
  if (publish) {
    const response = await api(admin, 'POST', `${base}/publish`, { revision: challenge.revision });
    expect(response.status()).toBe(200);
  }
  return challenge.id;
}

/** The stored documents of one version, as bytes, straight from the database. */
const storedVersion = (slug, number) =>
  withDatabase(async (db) => {
    const challenge = await db.collection('challenges').findOne({ slug });
    const version = await db
      .collection('challengeversions')
      .findOne({ challengeId: challenge._id, number });
    const tests = await db
      .collection('challengetestcases')
      .find({ _id: { $in: version.tests.map((t) => t.testCaseId) } })
      .sort({ _id: 1 })
      .toArray();
    return JSON.stringify({ version, tests });
  });

let admin;
let student;
let mainId;
let firstVersion;

async function addTest(page, { visibility, input, output, explanation, file }) {
  await link(page, 'Add a test case').click();
  await expect(page.getByRole('form', { name: 'Test case' })).toBeVisible();
  if (visibility === 'PUBLIC') await page.getByRole('radio', { name: /Public example/ }).check();
  if (file) {
    await page.getByLabel('Load input from a file').setInputFiles({
      name: 'case.in',
      mimeType: 'text/plain',
      buffer: Buffer.from(file),
    });
    await expect(field(page, 'Input')).toHaveValue(file.replace(/\r\n/g, '\n'));
  } else await field(page, 'Input').fill(input);
  await field(page, 'Expected output').fill(output);
  if (explanation) await field(page, 'Explanation (optional)').fill(explanation);
  await button(page, 'Add test case').click();
  await expect(page.getByText('The test case was added.')).toBeVisible();
}

test('an administrator writes a challenge, manages its tests and publishes it', async ({
  browser,
}) => {
  admin = await signedInAdmin(browser);
  await admin
    .getByRole('navigation', { name: 'Administration' })
    .getByRole('link', { name: 'Challenges' })
    .click();
  await expect(heading(admin, 'Manage challenges')).toBeVisible();

  await link(admin, 'New challenge').click();
  await field(admin, 'Title').fill(MAIN.title);
  await field(admin, 'Difficulty').selectOption('MEDIUM');
  await admin.getByRole('checkbox', { name: 'Strings' }).check();
  await button(admin, 'Create draft').click();
  await expect(heading(admin, MAIN.title)).toBeVisible();
  mainId = new URL(admin.url()).pathname.split('/').at(-1);
  await expect(button(admin, 'Publish version 1')).toBeDisabled();
  await expect(admin.getByText('Write the problem statement.')).toBeVisible();

  await link(admin, 'Edit content').click();
  await field(admin, 'Problem').fill('Print the **sum** of two numbers.');
  await field(admin, 'Input').fill('Two integers.');
  await field(admin, 'Output').fill('One integer.');
  await field(admin, 'Constraints').fill('- Both are small.');
  await field(admin, 'Time limit (ms)').fill('1500');
  await field(admin, 'Source code').fill(`// ${SECRET}\nint main() {}\n`);
  await button(admin, 'Save draft').click();
  await expect(admin.getByText('Draft saved.')).toBeVisible();
  await link(admin, 'Back to the challenge').first().click();

  await addTest(admin, {
    visibility: 'PUBLIC',
    input: '1 2\n',
    output: '3\n',
    explanation: 'The first example.',
  });
  await addTest(admin, { input: `${HIDDEN} one\n`, output: `${HIDDEN}\n` });
  await addTest(admin, {
    visibility: 'PUBLIC',
    file: '10 20\r\n',
    output: '30\n',
    explanation: 'Loaded from a file.',
  });
  await addTest(admin, { input: `${HIDDEN} unwanted\n`, output: 'x\n' });
  await expect(testRows(admin)).toHaveCount(4);

  await button(admin, 'Remove test 4').click();
  await expect(testRows(admin)).toHaveCount(3);

  await link(admin, 'Edit test 2').click();
  await expect(field(admin, 'Input')).toHaveValue(`${HIDDEN} one\n`);
  await field(admin, 'Expected output').fill(`${HIDDEN} corrected\n`);
  await button(admin, 'Save test case').click();
  await expect(admin.getByText('The test case was saved.')).toBeVisible();

  // Move the file's test to the top, with the keyboard.
  await button(admin, 'Move test 3 up').press('Enter');
  await expect(button(admin, 'Move test 2 up')).toBeFocused();
  await admin.keyboard.press('Enter');
  await expect(button(admin, 'Move test 1 down')).toBeFocused();
  await expect(testRows(admin).first()).toContainText('10 20');

  await button(admin, 'Publish version 1').click();
  await expect(admin.getByText('Version 1 is published.')).toBeVisible();
  await expect(admin.getByRole('region', { name: 'Versions' })).toContainText('Not validated');
  await expect(admin.getByRole('region', { name: 'History' })).toContainText('Published');

  await admin.getByRole('link', { name: 'Version 1', exact: true }).click();
  await button(admin, 'Show test 3').click();
  await expect(admin.getByLabel('Test 3 output')).toContainText(`${HIDDEN} corrected`);
  firstVersion = await storedVersion(MAIN.slug, 1);
});

test('students browse, search, filter and read published challenges', async ({ browser }) => {
  await createByApi(admin, {
    ...OTHER,
    difficulty: 'EASY',
    topic: 'arrays-hashing',
    publish: true,
  });
  await createByApi(admin, { ...UNPUBLISHED, difficulty: 'EASY', topic: 'strings' });

  student = await signedIn(browser, 'Student');
  await student
    .getByRole('navigation', { name: 'Account' })
    .getByRole('link', { name: 'Challenges' })
    .click();
  await expect(rows(student)).toHaveCount(2); // never the unpublished one
  await expect(rows(student).first()).toContainText(OTHER.title); // newest first

  await field(student, 'Difficulty').selectOption('MEDIUM');
  await expect(rows(student)).toHaveCount(1);
  await expect(rows(student)).toContainText(MAIN.title);
  await field(student, 'Difficulty').selectOption('');
  await expect(rows(student)).toHaveCount(2);

  await student.locator('summary').click();
  await tick(student, 'Arrays & Hashing');
  await expect(rows(student)).toContainText(OTHER.title);
  await expect(rows(student)).toHaveCount(1);
  await tick(student, 'Strings'); // both topics: nothing has both
  await expect(student.getByText('No challenges match these filters.')).toBeVisible();
  await button(student, 'Clear filters').click();
  await expect(rows(student)).toHaveCount(2);

  await field(student, 'Search by title').fill('SUM two');
  await button(student, 'Search').click();
  await expect(rows(student)).toHaveCount(1);
  await expect(student).toHaveURL(/q=SUM\+two/);
  await field(student, 'Search by title').fill('unfinished');
  await button(student, 'Search').click();
  await expect(student.getByText('No challenges match these filters.')).toBeVisible();
  await field(student, 'Search by title').fill('sum');
  await button(student, 'Search').click();

  await student.getByRole('link', { name: new RegExp(MAIN.title) }).click();
  await expect(heading(student, MAIN.title)).toBeVisible();
  await expect(student.locator('main strong').filter({ hasText: 'sum' })).toBeVisible();
  await expect(student.getByText('1500 ms per test')).toBeVisible();
  await expect(student.getByText('256 MB')).toBeVisible();
  await expect(student.getByRole('definition').filter({ hasText: 'C++17' })).toBeVisible();
  await expect(student.getByRole('region', { name: 'Constraints' })).toContainText(
    'Both are small',
  );
  // The public tests are the examples, in the administrator's order.
  await expect(student.getByLabel('Input 1')).toHaveText('10 20\n');
  await expect(student.getByLabel('Input 2')).toHaveText('1 2\n');
  await expect(student.getByLabel('Input 3')).toHaveCount(0);

  await link(student, 'All challenges').click();
  await expect(student).toHaveURL(/q=sum/);
  await student.getByRole('link', { name: new RegExp(MAIN.title) }).click();
});

test('a new version changes nothing until published, and keeps the old one', async () => {
  await admin.goto(`/admin/challenges/${mainId}`);
  await button(admin, 'Start a new version').click();
  await expect(admin.getByText('A new draft was started.')).toBeVisible();
  await link(admin, 'Edit content').click();
  await expect(field(admin, 'Address')).toBeDisabled();
  await expect(field(admin, 'Difficulty')).toBeDisabled();

  // The same draft saved from a second tab first: neither person's edit is lost.
  const secondTab = await admin.context().newPage();
  await secondTab.goto(admin.url());
  await field(secondTab, 'Title').fill(NEXT_TITLE);
  await button(secondTab, 'Save draft').click();
  await expect(secondTab.getByText('Draft saved.')).toBeVisible();
  await secondTab.close();
  await field(admin, 'Problem').fill('Add the two numbers.');
  await button(admin, 'Save draft').click();
  await expect(admin.getByText(/Not saved yet/)).toBeVisible();
  await expect(field(admin, 'Title')).toHaveValue(NEXT_TITLE);
  await expect(field(admin, 'Problem')).toHaveValue('Add the two numbers.');
  await button(admin, 'Save draft').click();
  await expect(admin.getByText('Draft saved.')).toBeVisible();
  await link(admin, 'Back to the challenge').first().click();

  await link(admin, 'Edit test 2').click();
  await field(admin, 'Input').fill('2 2\n');
  await field(admin, 'Expected output').fill('4\n');
  await button(admin, 'Save test case').click();
  await expect(admin.getByText('The test case was saved.')).toBeVisible();
  await addTest(admin, { input: `${HIDDEN} second version\n`, output: 'y\n' });

  await student.reload();
  await expect(heading(student, MAIN.title)).toBeVisible();
  await expect(student.getByLabel('Input 2')).toHaveText('1 2\n');
  await expect(student.getByText('Add the two numbers.')).toHaveCount(0);

  await field(admin, 'What changed (optional)').fill(`A clearer statement ${SECRET}`);
  await button(admin, 'Publish version 2').click();
  await expect(admin.getByText('Version 2 is published.')).toBeVisible();

  await student.reload();
  await expect(heading(student, NEXT_TITLE)).toBeVisible();
  await expect(student.getByText('Add the two numbers.')).toBeVisible();
  await expect(student.getByLabel('Input 2')).toHaveText('2 2\n');

  await admin.getByRole('link', { name: 'Version 1', exact: true }).click();
  await expect(heading(admin, MAIN.title)).toBeVisible();
  await button(admin, 'Show test 2').click();
  await expect(admin.getByLabel('Test 2 input')).toHaveText('1 2\n');
  expect(await storedVersion(MAIN.slug, 1)).toBe(firstVersion);

  // A version that is started and thrown away leaves both published ones alone.
  const secondVersion = await storedVersion(MAIN.slug, 2);
  await admin.goto(`/admin/challenges/${mainId}`);
  await button(admin, 'Start a new version').click();
  await button(admin, 'Discard draft').click();
  await expect(admin.getByText('The draft was discarded.')).toBeVisible();
  expect(await storedVersion(MAIN.slug, 2)).toBe(secondVersion);
});

test('only administrators manage challenges, and hidden data stays with them', async ({
  browser,
}) => {
  const base = `/api/admin/challenges/${mainId}`;
  const detail = await json(await api(admin, 'GET', base));
  const hiddenTest = detail.current.tests.find((t) => t.visibility === 'HIDDEN').id;
  const adminOnly = [
    ['GET', '/api/admin/challenges'],
    ['GET', base],
    ['GET', `${base}/versions/1`],
    ['GET', `${base}/versions/2/tests/${hiddenTest}`],
    ['POST', '/api/admin/challenges', { title: 'Intruder', difficulty: 'EASY' }],
    ['POST', `${base}/draft`, { revision: detail.revision }],
    ['POST', `${base}/publish`, { revision: detail.revision }],
    ['POST', `${base}/archive`, { revision: detail.revision }],
    ['DELETE', base, { revision: detail.revision }],
  ];

  const anonymous = await newPerson(browser, { outsider: true });
  await anonymous.goto(`/challenges/${MAIN.slug}`);
  await expect(anonymous).toHaveURL(/\/login\?next=/);
  await anonymous.goto('/admin/challenges');
  await expect(anonymous).toHaveURL(/\/login\?next=/);
  // With a valid anonymous CSRF token, so that what refuses the writes is sign-in.
  expect((await anonymous.request.get('/api/auth/csrf')).status()).toBe(200);
  for (const [method, path, data] of [['GET', '/api/challenges'], ...adminOnly]) {
    const response = await outsiderRequest(anonymous, method, path, data);
    expect(response.status(), `anonymous ${method} ${path}`).toBe(401);
  }

  const employer = await signedIn(browser, 'Employer');
  for (const person of [student, employer]) {
    await person.goto('/admin/challenges');
    await expect(person).not.toHaveURL(/\/admin/);
    for (const [method, path, data] of adminOnly) {
      const response = await outsiderRequest(person, method, path, data);
      expect(response.status(), `${method} ${path}`).toBe(403);
    }
    expect((await outsiderRequest(person, 'GET', `/api/challenges/${MAIN.slug}`)).status()).toBe(
      200,
    );
    for (const path of [
      UNPUBLISHED.slug,
      `${MAIN.slug}/versions/1`,
      `${MAIN.slug}/tests/${hiddenTest}`,
      mainId,
    ]) {
      const response = await outsiderRequest(person, 'GET', `/api/challenges/${path}`);
      expect(response.status(), path).toBe(404);
    }
    await outsiderRequest(person, 'GET', '/api/challenges?q=e2e&limit=50');
  }
  await student.goto(`/challenges/${UNPUBLISHED.slug}`);
  await expect(heading(student, 'Challenge not found')).toBeVisible();

  // Even an administrator needs the CSRF token and the current revision.
  const forged = await admin.request.post(`${base}/archive`, {
    data: { revision: detail.revision },
  });
  expect(forged.status()).toBe(403);
  expect((await forged.json()).error.code).toBe('CSRF_INVALID');
  const stale = await api(admin, 'POST', `${base}/archive`, { revision: 1 });
  expect((await stale.json()).error.code).toBe('STALE_REVISION');
  const after = await json(await api(admin, 'GET', base));
  expect([after.status, after.revision]).toEqual(['PUBLISHED', detail.revision]);
});

test('archiving closes a challenge to students and keeps every version', async () => {
  const secondVersion = await storedVersion(MAIN.slug, 2);
  await student.goto(`/challenges/${MAIN.slug}`);
  await expect(heading(student, NEXT_TITLE)).toBeVisible();

  await admin.goto(`/admin/challenges/${mainId}`);
  await button(admin, 'Archive').click();
  await expect(admin.getByText('The challenge is archived.')).toBeVisible();
  await expect(admin.getByRole('region', { name: 'Publishing' }).getByRole('button')).toHaveCount(
    0,
  );
  await expect(link(admin, 'Add a test case')).toHaveCount(0);

  await student.reload();
  await expect(heading(student, 'This challenge has been archived')).toBeVisible();
  await expect(student.getByText('Add the two numbers.')).toHaveCount(0);
  expect((await outsiderRequest(student, 'GET', `/api/challenges/${MAIN.slug}`)).status()).toBe(
    410,
  );
  await student.goto('/challenges');
  await expect(rows(student)).toHaveCount(1);
  await expect(rows(student)).toContainText(OTHER.title);

  await admin.goto('/admin/challenges');
  await field(admin, 'Status').selectOption('ARCHIVED');
  await expect(rows(admin)).toHaveCount(1);
  await expect(rows(admin)).toContainText('v2 archived');
  await admin.getByRole('link', { name: new RegExp(NEXT_TITLE) }).click();
  await admin.getByRole('link', { name: 'Version 1', exact: true }).click();
  await expect(heading(admin, MAIN.title)).toBeVisible();
  expect(await storedVersion(MAIN.slug, 1)).toBe(firstVersion);
  expect(await storedVersion(MAIN.slug, 2)).toBe(secondVersion);

  // A challenge that was never published can be deleted outright.
  await admin.goto('/admin/challenges?status=DRAFT');
  await admin.getByRole('link', { name: new RegExp(UNPUBLISHED.title) }).click();
  await button(admin, 'Delete challenge').click();
  await expect(admin.getByText(`${UNPUBLISHED.title} was deleted.`)).toBeVisible();
  const left = await withDatabase((db) =>
    db.collection('challengeversions').countDocuments({ title: UNPUBLISHED.title }),
  );
  expect(left).toBe(0);
});

test('the content loader adds the demo challenges once', async () => {
  const backend = fileURLToPath(new URL('../../backend/', import.meta.url));
  const load = () =>
    execFileSync(
      process.execPath,
      ['src/scripts/seedChallenges.js', '--dir', 'src/scripts/seed/challenges-demo'],
      {
        cwd: backend,
        // The loader resolves --dir from where npm was run (INIT_CWD), here backend/.
        env: { ...process.env, INIT_CWD: backend, MONGODB_URI: E2E.mongoUri },
        stdio: 'pipe',
      },
    ).toString();
  expect(load()).toContain('created   demo-sum-two-numbers');
  expect(load()).toContain('unchanged demo-sum-two-numbers');

  await student.goto('/challenges');
  await expect(rows(student)).toHaveCount(3);
  await student.getByRole('link', { name: /Demo: Sum of Two Numbers/ }).click();
  await expect(student.getByLabel('Input 1')).toHaveText('2 3\n');
  await expect(student.getByLabel('Input 2')).toHaveCount(0); // its other tests are hidden
});

test('nothing hidden reached anyone but an administrator', () => {
  expect(outsiderBodies.length).toBeGreaterThan(60);
  const everything = outsiderBodies.join('\n');
  expect(everything).toContain(NEXT_TITLE); // the recording works
  for (const marker of NEVER) expect(everything, marker).not.toContain(marker);
  for (const key of ['referenceSolution', 'expectedOutput', 'testCaseId']) {
    expect(everything, key).not.toContain(key);
  }
});

test('every challenge request the app makes succeeded against the real API', () => {
  const adminBase = '/api/admin/challenges';
  const expected = [
    'GET /api/challenges',
    'GET /api/challenges/:slug',
    `GET ${adminBase}`,
    `POST ${adminBase}`,
    `GET ${adminBase}/:id`,
    `DELETE ${adminBase}/:id`,
    `GET ${adminBase}/:id/versions/:n`,
    `GET ${adminBase}/:id/versions/:n/tests/:id`,
    `POST ${adminBase}/:id/draft`,
    `PATCH ${adminBase}/:id/draft`,
    `DELETE ${adminBase}/:id/draft`,
    `POST ${adminBase}/:id/draft/tests`,
    `PUT ${adminBase}/:id/draft/tests/:id`,
    `DELETE ${adminBase}/:id/draft/tests/:id`,
    `PUT ${adminBase}/:id/draft/test-order`,
    `POST ${adminBase}/:id/publish`,
    `POST ${adminBase}/:id/archive`,
  ];
  expect(expected.filter((request) => !succeeded.has(request))).toEqual([]);
});
