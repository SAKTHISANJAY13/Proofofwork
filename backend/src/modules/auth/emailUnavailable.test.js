import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
  testEnv,
} from '../../test/helpers.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const register = (client, email) =>
  client.post('/api/auth/register', {
    email,
    password: STRONG_PASSWORD,
    fullName: 'Ada Lovelace',
    role: 'STUDENT',
  });
const forgot = (client, email) => client.post('/api/auth/forgot-password', { email });

describe('when email can’t be delivered', () => {
  it('says so alike for known and unknown addresses, changing nothing else', async () => {
    const ctx = buildTestApp({ env: testEnv({ EMAIL_DELIVERY: 'disabled' }) });
    await signUp(ctx, { email: 'known@example.com' });
    const visitor = await createClient(ctx.app).init();

    const answers = [
      await register(visitor, 'new@example.com'),
      await register(visitor, 'known@example.com'),
      await forgot(visitor, 'known@example.com'),
      await forgot(visitor, 'nobody@example.com'),
    ];

    expect(answers.map((res) => res.status)).toEqual([202, 202, 204, 204]);
    for (const res of answers) expect(res.headers['x-email-delivery']).toBe('unavailable');
    expect(answers[0].body).toEqual(answers[1].body);
    // Still queued, to wait for a transport: nothing is thrown away.
    expect(ctx.emailQueue.jobs.map((job) => job.template)).toEqual(
      expect.arrayContaining(['VERIFY_EMAIL', 'ACCOUNT_EXISTS', 'RESET_PASSWORD']),
    );
  });

  it('says nothing while email works', async () => {
    const ctx = buildTestApp();
    const visitor = await createClient(ctx.app).init();
    const res = await register(visitor, 'new@example.com');
    expect(res.headers['x-email-delivery']).toBeUndefined();
  });
});
