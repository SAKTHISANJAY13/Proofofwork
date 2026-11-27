import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { Redis } from 'ioredis';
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
