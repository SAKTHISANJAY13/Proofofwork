/**
 * Submission journeys against the real stack with **no sandbox configured**:
 * submitting, history, pinned versions, queue recovery, retrying, privacy and account
 * deletion. Submissions stay queued; a failed one is prepared in the E2E database.
 * Grading is tested in evaluation.spec.js (`npm run test:e2e:exec`).
 */
/* global document, history, indexedDB, caches */ // used inside page.evaluate
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { Redis } from 'ioredis';
import mongoose from 'mongoose';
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

/** In what only an administrator may receive. */
const HIDDEN = 'e2eSubHIDDEN';
const SECRET = 'e2eSubSECRET';
const DRAFT = 'e2eSubDRAFT';
/** In students' code: only its owner may receive it. */
const SOURCE = 'e2eSubSOURCE';

const CHALLENGE = { title: 'E2E Queue Sum', slug: 'e2e-queue-sum' };
/** Stays published to the end. */
const SPARE = { title: 'E2E Queue Spare', slug: 'e2e-queue-spare' };
const code = (label) => `// ${SOURCE} ${label}\nint main() {\n\treturn 0;\n}\n`;

/** API bodies received by each person, by name. */
const bodies = { owner: [], other: [], employer: [], anonymous: [] };

async function newPerson(browser, name) {
  const context = await browser.newContext();
  context.on('response', async (response) => {
    if (!new URL(response.url()).pathname.startsWith('/api/') || !name) return;
    bodies[name].push(await response.text().catch(() => ''));
  });
  context.on('page', (page) => page.on('dialog', (dialog) => dialog.accept()));
  return context.newPage();
}

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const link = (page, name) => page.getByRole('link', { name, exact: true });
const editor = (page) => page.getByRole('textbox', { name: 'Source code' });
const status = (page) => page.getByRole('region', { name: 'Status' });
const rows = (page) => page.getByRole('list', { name: 'Submissions' }).getByRole('listitem');
const json = async (response) => (await response.json()).data;
const idFrom = (page) => new URL(page.url()).pathname.split('/')[2];

/** A request as this person, with the body kept for the privacy check. */
async function request(page, name, method, path, data) {
  const response = await api(page, method, path, data);
  bodies[name].push(await response.text());
  return response;
}

async function register(page, role, name) {
  const email = uniqueEmail(`submit-${name}`);
  await page.goto('/register');
  if (role === 'Employer') await page.getByText('Employer', { exact: true }).click();
  await page.getByLabel('Full name').fill(`E2E ${name}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  return email;
}

async function verify(page, email) {
  await page.goto(await emailLink(email, '/verify-email'));
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible();
}

async function logIn(page, email) {
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(/\/(student|employer)$/);
}

const record = (id) =>
  withDatabase((db) =>
    db.collection('submissions').findOne({ _id: new mongoose.Types.ObjectId(id) }),
  );

const change = (id, set) =>
  withDatabase((db) =>
    db.collection('submissions').updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: set }),
  );

/** What three faulted evaluations leave behind, prepared here: nothing runs. */
const markFailed = (id) =>
  change(id, {
    state: 'INTERNAL_ERROR',
    claims: 3,
    faults: 3,
    lease: null,
    failure: { reason: 'EVALUATION_FAULTS', at: new Date() },
    stateChangedAt: new Date(),
    'dispatch.nextAttemptAt': null,
  });

async function withRedis(use) {
  const redis = new Redis(E2E.redisUrl);
  try {
    return await use(redis);
  } finally {
    redis.disconnect();
  }
}

const jobData = (id) =>
  withRedis((redis) => redis.hget(`bull:evaluation:submission-${id}`, 'data'));

let admin;
let adminChallenge;
let student;
let studentEmail;
let other;
const mine = {};

/** Write and publish a challenge through the API: its own journeys are elsewhere. */
async function publishChallenge({ title, slug }) {
  const topics = await json(await api(admin, 'GET', '/api/skills?kind=TOPIC&limit=50'));
  let challenge = await json(
    await api(admin, 'POST', '/api/admin/challenges', {
      title,
      slug,
      difficulty: 'EASY',
      topicIds: [topics.find((t) => t.slug === 'strings').id],
      statement: 'First statement.',
      inputFormat: 'Two integers.',
      outputFormat: 'One integer.',
      constraints: 'Small.',
      referenceSolution: { language: 'cpp17', sourceCode: `// ${SECRET}\nint main() {}\n` },
    }),
  );
  const base = `/api/admin/challenges/${challenge.id}`;
  for (const [visibility, input] of [
    ['PUBLIC', '1 2\n'],
    ['HIDDEN', `${HIDDEN}\n`],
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
  return json(await api(admin, 'POST', `${base}/publish`, { revision: challenge.revision }));
}

test.beforeAll(async ({ browser }) => {
  const email = uniqueEmail('submit-admin');
  createAdmin(email);
  admin = await newPerson(browser);
  await admin.goto('/login');
  await signIn(admin, email);
  await expect(admin).toHaveURL(/\/admin$/);

  adminChallenge = await publishChallenge(CHALLENGE);
  await publishChallenge(SPARE);
});

test('an unverified student can’t submit; after verifying they can', async ({ browser }) => {
  student = await newPerson(browser, 'owner');
  studentEmail = await register(student, 'Student', 'owner');
  // Registration doesn't sign in, and an unverified account may.
  await logIn(student, studentEmail);
  await student.goto(`/challenges/${CHALLENGE.slug}`);
  const panel = student.getByRole('region', { name: 'Your solution' });
  await expect(panel).toContainText('Verify your email address to submit a solution.');
  await expect(editor(student)).toHaveCount(0);
  const refused = await request(student, 'owner', 'POST', '/api/submissions', {
    challenge: CHALLENGE.slug,
    version: 1,
    language: 'cpp17',
    sourceCode: code('unverified'),
    requestId: crypto.randomUUID(),
  });
  expect((await refused.json()).error.code).toBe('EMAIL_NOT_VERIFIED');

  await verify(student, studentEmail);
  await student.goto(`/challenges/${CHALLENGE.slug}`);
  await expect(editor(student)).toBeVisible();
});

test('a submission is saved, queued and honestly reported', async () => {
  await editor(student).fill(code('first'));
  await button(student, 'Submit version 1').click();
  await expect(student.getByText('Submission saved')).toBeVisible();

  // Nothing of the code is in the browser's storage.
  const kept = await student.evaluate(async () => ({
    local: JSON.stringify(localStorage),
    session: JSON.stringify(sessionStorage),
    databases: (await indexedDB.databases()).length,
    caches: (await caches.keys()).length,
    history: JSON.stringify(history.state),
    cookies: document.cookie,
  }));
  expect(JSON.stringify(kept)).not.toContain(SOURCE);
  expect([kept.databases, kept.caches]).toEqual([0, 0]);

  await link(student, 'View your submission').click();
  await expect(heading(student, CHALLENGE.title)).toBeVisible();
  await expect(status(student)).toContainText('Queued');
  await expect(status(student)).toContainText('Nothing has been judged yet.');
  await expect(student.getByLabel('Source code')).toContainText(`${SOURCE} first`);
  mine.first = idFrom(student);

  const doc = await record(mine.first);
  expect(doc).toMatchObject({
    state: 'QUEUED',
    claims: 0,
    lease: null,
    verdict: null,
    sourceCode: code('first'),
    challengeSnapshot: { versionNumber: 1 },
  });
  expect(doc.dispatch.deliveries).toBeGreaterThan(0);
  // The queue knows an id and nothing else.
  expect(JSON.parse(await jobData(mine.first))).toEqual({ submissionId: mine.first });
});

test('a second submission is kept separately, and history can be filtered', async () => {
  await link(student, 'Open the challenge').click();
  // The code is still in the editor after moving around.
  await expect(editor(student)).toHaveValue(code('first'));
  await editor(student).fill(code('second'));
  await button(student, 'Submit version 1').click();
  await expect(student.getByText('Submission saved')).toBeVisible();

  await link(student, 'Your submissions for this challenge').click();
  await expect(rows(student)).toHaveCount(2);
  await expect(student).toHaveURL(new RegExp(`challenge=${CHALLENGE.slug}`));
  await rows(student).first().getByRole('link').click();
  await expect(student.getByLabel('Source code')).toContainText(`${SOURCE} second`);
  mine.second = idFrom(student);
  expect(mine.second).not.toBe(mine.first);

  await student
    .getByRole('navigation', { name: 'Account' })
    .getByRole('link', { name: 'Submissions' })
    .click();
  await expect(heading(student, 'Your submissions')).toBeVisible();
  await expect(rows(student)).toHaveCount(2);
  await expect(rows(student).first()).toContainText('Version 1 · C++17');
});

test('unsent code survives signing in again, and is lost on reload', async () => {
  await student.goto(`/challenges/${CHALLENGE.slug}`);
  await editor(student).fill(code('unsent'));
  await withDatabase(async (db) => {
    const user = await db.collection('users').findOne({ email: studentEmail });
    await db
      .collection('sessions')
      .updateMany({ userId: user._id }, { $set: { revokedAt: new Date() } });
  });

  await button(student, 'Submit version 1').click();
  await expect(student).toHaveURL(/\/login\?next=/);
  await signIn(student, studentEmail);
  await expect(editor(student)).toHaveValue(code('unsent'));

  await student.reload(); // the browser asks first; the dialog is accepted
  await expect(editor(student)).toHaveValue('');
  const count = await withDatabase((db) =>
    db.collection('submissions').countDocuments({ sourceCode: code('unsent') }),
  );
  expect(count).toBe(0);
});

test('a version published meanwhile is never submitted against silently', async () => {
  await student.goto(`/challenges/${CHALLENGE.slug}`);
  await editor(student).fill(code('across versions'));

  const base = `/api/admin/challenges/${adminChallenge.id}`;
  let draft = await json(
    await api(admin, 'POST', `${base}/draft`, { revision: adminChallenge.revision }),
  );
  draft = await json(
    await api(admin, 'PATCH', `${base}/draft`, {
      revision: draft.revision,
      statement: 'Second statement.',
    }),
  );
  adminChallenge = await json(
    await api(admin, 'POST', `${base}/publish`, { revision: draft.revision }),
  );
  // And a third that stays a draft.
  const third = await json(
    await api(admin, 'POST', `${base}/draft`, { revision: adminChallenge.revision }),
  );
  adminChallenge = await json(
    await api(admin, 'PATCH', `${base}/draft`, {
      revision: third.revision,
      statement: `${DRAFT} statement.`,
    }),
  );

  await button(student, 'Submit version 1').click();
  await expect(student.getByText('This challenge has been updated')).toBeVisible();
  await button(student, 'Show the new version').click();
  await expect(student.getByText('Second statement.')).toBeVisible();
  await expect(editor(student)).toHaveValue(code('across versions'));
  await button(student, 'Submit version 2').click();
  await expect(student.getByText('Submission saved')).toBeVisible();
  await link(student, 'View your submission').click();
  mine.third = idFrom(student);
  expect((await record(mine.third)).challengeSnapshot.versionNumber).toBe(2);

  await student.goto(`/submissions/${mine.first}/challenge`);
  await expect(student.getByText('A newer version has been published')).toBeVisible();
  await expect(student.getByText('First statement.')).toBeVisible();
  await expect(student.getByText('Second statement.')).toHaveCount(0);
});

test('an open page follows a status change, and a failed submission can be retried', async () => {
  await student.goto(`/submissions/${mine.first}`);
  await expect(status(student)).toContainText('Queued');
  await markFailed(mine.first);
  // No reload: the page asks for the status.
  await expect(status(student)).toContainText('Not processed', { timeout: 15_000 });
  await expect(status(student)).toContainText('It doesn’t count against you.');

  const before = await record(mine.first);
  await button(student, 'Retry submission').click();
  await expect(link(student, 'This is a retry of an earlier submission')).toBeVisible();
  mine.retry = idFrom(student);
  expect(mine.retry).not.toBe(mine.first);
  await expect(status(student)).toContainText('Queued');
  expect(await record(mine.retry)).toMatchObject({
    attempt: 2,
    claims: 0,
    sourceCode: before.sourceCode,
    challengeSnapshot: { versionNumber: 1 },
  });
  expect(await record(mine.first)).toEqual(before);
});

test('archiving keeps history and the pinned version, and allows a retry', async () => {
  const base = `/api/admin/challenges/${adminChallenge.id}`;
  const discarded = await json(
    await api(admin, 'DELETE', `${base}/draft`, { revision: adminChallenge.revision }),
  );
  const archived = await api(admin, 'POST', `${base}/archive`, { revision: discarded.revision });
  expect(archived.status()).toBe(200);

  await student.goto(`/challenges/${CHALLENGE.slug}`);
  await expect(heading(student, 'This challenge has been archived')).toBeVisible();
  await expect(editor(student)).toHaveCount(0);
  const refused = await request(student, 'owner', 'POST', '/api/submissions', {
    challenge: CHALLENGE.slug,
    version: 2,
    language: 'cpp17',
    sourceCode: code('too late'),
    requestId: crypto.randomUUID(),
  });
  expect(refused.status()).toBe(410);

  await student.goto('/submissions');
  await expect(rows(student)).toHaveCount(4);
  await markFailed(mine.third);
  await student.goto(`/submissions/${mine.third}`);
  await expect(student.getByText('This challenge has since been archived.')).toBeVisible();
  await button(student, 'Retry submission').click();
  await expect(link(student, 'This is a retry of an earlier submission')).toBeVisible();
  await link(student, 'Read the version you submitted against').click();
  await expect(student.getByText('This challenge has been archived')).toBeVisible();
  await expect(student.getByText('Second statement.')).toBeVisible();
});

test('jobs lost from Redis are delivered again from the database', async () => {
  const queued = await withDatabase((db) =>
    db.collection('submissions').find({ state: 'QUEUED' }).toArray(),
  );
  expect(queued.length).toBeGreaterThanOrEqual(3);
  await withRedis(async (redis) => {
    const keys = await redis.keys('bull:evaluation:*');
    if (keys.length) await redis.del(...keys);
  });
  expect(await jobData(mine.second)).toBeNull();
  // Rather than wait for the next scheduled check, make them due now.
  await withDatabase((db) =>
    db
      .collection('submissions')
      .updateMany(
        { state: 'QUEUED' },
        { $set: { 'dispatch.nextAttemptAt': new Date(Date.now() - 1000) } },
      ),
  );

  for (const { _id } of queued) {
    await expect.poll(() => jobData(String(_id)), { timeout: 10_000 }).not.toBeNull();
  }
  await withRedis(async (redis) => {
    expect(await redis.llen('bull:evaluation:wait')).toBe(queued.length);
  });
  const after = await withDatabase((db) =>
    db.collection('submissions').find({ state: 'QUEUED' }).toArray(),
  );
  expect(after.map((s) => [s.claims, s.verdict])).toEqual(queued.map(() => [0, null]));
});

test('the limit of five a minute is explained, and keeps the code', async () => {
  await student.goto(`/challenges/${SPARE.slug}`);
  for (let i = 1; i <= 5; i += 1) {
    await editor(student).fill(code(`limit ${i}`));
    await student.getByRole('button', { name: /^Submit version/ }).click();
    await expect(student.getByText('Submission saved')).toBeVisible();
    await expect(editor(student)).toBeEditable();
  }
  await editor(student).fill(code('limit 6'));
  await student.getByRole('button', { name: /^Submit version/ }).click();
  await expect(student.getByText('Submission limit reached')).toBeVisible();
  await expect(editor(student)).toHaveValue(code('limit 6'));
});

test('the submission pages work at 390 px and from the keyboard', async () => {
  await student.setViewportSize({ width: 390, height: 844 });
  const fits = async (name) => {
    const overflow = await student.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, name).toBeLessThanOrEqual(0);
  };
  await student.goto(`/challenges/${SPARE.slug}`);
  await editor(student).fill(`// ${SOURCE} ${'long-line-'.repeat(60)}\n`);
  await fits('challenge page');
  await editor(student).press('Tab');
  await expect(student.getByRole('button', { name: /^Submit version/ })).toBeFocused();
  for (const [name, path] of [
    ['history', '/submissions'],
    ['filtered history', `/submissions?challenge=${CHALLENGE.slug}`],
    ['detail', `/submissions/${mine.retry}`],
    ['failed detail', `/submissions/${mine.third}`],
    ['pinned version', `/submissions/${mine.first}/challenge`],
  ]) {
    await student.goto(path);
    await expect(student.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(student.getByRole('status', { name: /Loading/ })).toHaveCount(0);
    await fits(name);
  }
  // On a phone the links are behind the menu button, and still fit when it is open.
  const menu = student.getByRole('button', { name: 'Menu' });
  const link = student
    .getByRole('navigation', { name: 'Account' })
    .getByRole('link', { name: 'Submissions' });
  await expect(link).toBeHidden();
  await menu.press('Enter');
  await expect(link).toBeVisible();
  await student.setViewportSize({ width: 360, height: 740 });
  await fits('history at 360 px with the menu open');
  await menu.press('Escape');
  await expect(link).toBeHidden();
  await expect(menu).toBeFocused();
  await student.setViewportSize({ width: 1280, height: 720 });
});

test('nobody else can reach a student’s submissions or code', async ({ browser }) => {
  const id = mine.first;
  const paths = [
    ['GET', `/api/submissions/${id}`],
    ['GET', `/api/submissions/${id}/status`],
    ['GET', `/api/submissions/${id}/challenge`],
    ['POST', `/api/submissions/${id}/retry`],
  ];

  other = await newPerson(browser, 'other');
  const otherEmail = await register(other, 'Student', 'other');
  await verify(other, otherEmail);
  await logIn(other, otherEmail);
  for (const [method, path] of paths) {
    expect((await request(other, 'other', method, path)).status(), path).toBe(404);
  }
  await other.goto(`/submissions/${id}`);
  await expect(heading(other, 'Submission not found')).toBeVisible();
  await other.goto(`/submissions/${id}/challenge`);
  await expect(heading(other, 'Submission not found')).toBeVisible();
  await other.goto('/submissions');
  await expect(other.getByText('You haven’t submitted anything yet.')).toBeVisible();
  expect(await json(await request(other, 'other', 'GET', '/api/submissions'))).toEqual([]);

  const employer = await newPerson(browser, 'employer');
  const employerEmail = await register(employer, 'Employer', 'employer');
  await verify(employer, employerEmail);
  await logIn(employer, employerEmail);
  const anonymous = await newPerson(browser, 'anonymous');
  await anonymous.goto(`/submissions/${id}`);
  await expect(anonymous).toHaveURL(/\/login\?next=/);
  expect((await anonymous.request.get('/api/auth/csrf')).status()).toBe(200);
  for (const [name, page, expected] of [
    ['employer', employer, 403],
    ['anonymous', anonymous, 401],
  ]) {
    for (const [method, path] of [['GET', '/api/submissions'], ...paths]) {
      expect((await request(page, name, method, path)).status(), `${name} ${path}`).toBe(expected);
    }
  }
  await employer.goto(`/submissions/${id}`);
  await expect(employer).toHaveURL(/\/employer$/);
  for (const [method, path] of paths) {
    expect((await api(admin, method, path)).status(), `admin ${path}`).toBe(403);
  }
  // The student's public profile says nothing about submissions.
  const publicLink = await json(await api(student, 'POST', '/api/students/me/public-link'));
  const profile = await anonymous.request.get('/api/public/profile', {
    headers: { 'X-Profile-Token': publicLink.urlPath.split('#')[1] },
  });
  expect(profile.status()).toBe(200);
  bodies.anonymous.push(await profile.text());
});

test('deleting the account removes the submissions for good', async () => {
  const ids = await withDatabase(async (db) => {
    const user = await db.collection('users').findOne({ email: studentEmail });
    const docs = await db.collection('submissions').find({ studentId: user._id }).toArray();
    return docs.map((d) => String(d._id));
  });
  expect(ids.length).toBeGreaterThanOrEqual(9);

  await student.goto('/settings/security');
  await student.getByLabel('Type "DELETE" to confirm').fill('DELETE');
  await student.getByLabel('Your password').last().fill(PASSWORD);
  await button(student, 'Permanently delete my account').click();
  await expect(student.getByText('Your account has been deleted')).toBeVisible();

  const leftovers = () =>
    withDatabase((db) =>
      db.collection('submissions').countDocuments({
        _id: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) },
      }),
    );
  expect(await leftovers()).toBe(0);
  // Jobs may still wait in Redis, holding only ids; sweeps bring nothing back.
  await student.waitForTimeout(2500);
  expect(await leftovers()).toBe(0);
});

test('nothing private reached anyone it shouldn’t, or the worker’s log', async () => {
  const everything = Object.values(bodies).flat().join('\n');
  expect(bodies.owner.join('')).toContain(SOURCE); // the recording works
  for (const marker of [HIDDEN, SECRET, DRAFT]) {
    expect(everything, marker).not.toContain(marker);
  }
  for (const name of ['other', 'employer', 'anonymous']) {
    expect(bodies[name].length, name).toBeGreaterThan(0);
    expect(bodies[name].join(''), name).not.toContain(SOURCE);
  }
  expect(everything).not.toMatch(/referenceSolution|testCaseId|expectedOutput|challengeSnapshot/);
  expect(everything).not.toMatch(/"verdict":"|ACCEPTED"|WRONG_ANSWER|COMPILATION_ERROR/);

  const log = await readFile(fileURLToPath(E2E.workerLog), 'utf8');
  expect(log).not.toContain(SOURCE);
  await withRedis(async (redis) => {
    for (const key of await redis.keys('bull:evaluation:*')) {
      const value = (await redis.type(key)) === 'hash' ? await redis.hgetall(key) : {};
      expect(JSON.stringify(value), key).not.toContain(SOURCE);
    }
  });
});
