import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
} from '../test/helpers.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const loginBody = { email: 'c1@example.com', password: STRONG_PASSWORD };

describe('CSRF protection (C-01)', () => {
  it('rejects unsafe requests without a token, even on public endpoints', async () => {
    const { app } = buildTestApp();
    const res = await request(app).post('/api/auth/login').send(loginBody);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });

  it('rejects a header that does not match the cookie', async () => {
    const { app } = buildTestApp();
    const client = await createClient(app).init();
    const res = await client.post('/api/auth/login', loginBody, {
      csrf: false,
      headers: { 'X-CSRF-Token': 'forged.value' },
    });
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });

  it('rejects a matching but unsigned/forged cookie+header pair (cookie tossing)', async () => {
    const { app } = buildTestApp();
    const client = createClient(app);
    client.setCookie('pw_csrf', 'attacker.chosen');
    const res = await client.post('/api/auth/login', loginBody);
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });

  it('an anonymous token stops working after login (token is bound to the session)', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'c1@example.com' });
    // signUp logged in, so the server rotated pw_csrf. Reuse a fresh anonymous token:
    const anon = createClient(ctx.app);
    await anon.init();
    client.setCookie('pw_csrf', anon.cookie('pw_csrf'));
    const res = await client.post('/api/auth/logout');
    expect(res.status).toBe(403);
  });

  it('a token signed for one session is rejected for another', async () => {
    const ctx = buildTestApp();
    const a = await signUp(ctx, { email: 'c-a@example.com' });
    const b = await signUp(ctx, { email: 'c-b@example.com' });
    a.setCookie('pw_csrf', b.cookie('pw_csrf'));
    expect((await a.post('/api/auth/logout')).status).toBe(403);
  });

  it('GET requests do not need a token', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'c-get@example.com' });
    expect((await client.get('/api/auth/me', { csrf: false })).status).toBe(200);
  });

  it('rejects non-JSON bodies on state-changing requests (415)', async () => {
    const { app } = buildTestApp();
    const client = await createClient(app).init();
    const res = await request(app)
      .post('/api/auth/login')
      .set('Cookie', `pw_csrf=${client.cookie('pw_csrf')}`)
      .set('X-CSRF-Token', client.cookie('pw_csrf'))
      .type('form')
      .send('email=a@b.c&password=x');
    expect(res.status).toBe(415);
  });
});
