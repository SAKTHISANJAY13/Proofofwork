import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { Redis } from 'ioredis';
import mongoose from 'mongoose';
import { E2E } from '../config.js';

export const PASSWORD = 'correct horse battery staple';
export const NEW_PASSWORD = 'violet otters juggle quietly';

let n = 0;
export const uniqueEmail = (tag) => `${tag}-${Date.now()}-${n++}@example.com`;

/** Rate limits are real; reset the E2E Redis db between tests so they stay independent. */
export async function resetRateLimits() {
  const redis = new Redis(E2E.redisUrl);
  const keys = await redis.keys('rl:*');
  if (keys.length) await redis.del(...keys);
  await redis.del(...(await redis.keys('email-cap:*')).concat('__none__'));
  redis.disconnect();
}

/**
 * Wait for the worker's console transport to print an email to `email` containing
 * a link to `path` (e.g. "/verify-email") and return that link.
 */
export async function emailLink(email, path, { after = 0 } = {}) {
  const logPath = fileURLToPath(E2E.workerLog);
  const pattern = new RegExp(`https?://[^\\s]+${path}#token=[A-Za-z0-9_-]+`);
  let link = null;
  await expect
    .poll(
      async () => {
        const blocks = (await readFile(logPath, 'utf8')).split('─'.repeat(64));
        const mine = blocks
          .map((b, i) => ({ b, i }))
          .filter(({ b }) => b.includes(`To:      ${email}`))
          .map(({ i }) => blocks[i + 1] ?? '')
          .filter((body) => pattern.test(body));
        link = mine.length > after ? mine.at(-1).match(pattern)[0] : null;
        return link;
      },
      { timeout: 15_000, message: `email with ${path} link for ${email}` },
    )
    .toBeTruthy();
  return link;
}

/** Wait for an email to `email` whose subject contains `subject`. */
export async function emailWithSubject(email, subject) {
  const logPath = fileURLToPath(E2E.workerLog);
  await expect
    .poll(
      async () =>
        (await readFile(logPath, 'utf8'))
          .split('─'.repeat(64))
          .some(
            (block) =>
              block.includes(`To:      ${email}`) &&
              new RegExp(`Subject: .*${subject}`).test(block),
          ),
      { timeout: 15_000, message: `email "${subject}" to ${email}` },
    )
    .toBe(true);
}

/** Create an administrator the only supported way: the CLI script, password on stdin. */
export function createAdmin(email) {
  execFileSync(process.execPath, ['src/scripts/createAdmin.js', '--email', email], {
    cwd: fileURLToPath(new URL('../../backend/', import.meta.url)),
    env: { ...process.env, MONGODB_URI: E2E.mongoUri },
    input: PASSWORD,
    stdio: 'pipe',
  });
}

/** Look at (or prepare) the E2E database directly, for what no page can show. */
export async function withDatabase(use) {
  if (!E2E.mongoUri.includes('/proofwork_e2e')) throw new Error('Not the E2E database');
  const connection = await mongoose.createConnection(E2E.mongoUri).asPromise();
  try {
    return await use(connection.db);
  } finally {
    await connection.close();
  }
}

/** Register through the UI and verify via the emailed link. */
export async function registerAndVerify(page, { email, role = 'Student', name = 'E2E User' }) {
  await page.goto('/register');
  if (role === 'Employer') await page.getByText('Employer', { exact: true }).click();
  await page.getByLabel('Full name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await page.goto(await emailLink(email, '/verify-email'));
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible();
}

export async function signIn(page, email, password = PASSWORD) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Send a request as the signed-in person, bypassing the interface. */
export async function api(page, method, path, data) {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((c) => c.name === 'pw_csrf')?.value;
  return page.request.fetch(path, {
    method,
    data,
    headers: { 'X-CSRF-Token': csrf ?? '' },
  });
}
