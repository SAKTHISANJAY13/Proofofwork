import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { createLogger } from '../config/logger.js';
import {
  OTHER_STRONG_PASSWORD,
  STRONG_PASSWORD,
  buildTestApp,
  connectTestDb,
  createClient,
  disconnectTestDb,
} from './helpers.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

/** Logger that keeps every line in memory, configured exactly like production's. */
function capturingLogger() {
  const lines = [];
  const destination = new Writable({
    write(chunk, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  return { logger: createLogger({ level: 'trace', destination }), text: () => lines.join('') };
}

describe('privacy and logging (G-*)', () => {
  it('G-01/G-03 a full auth flow never logs or returns secrets', async () => {
    const { logger, text } = capturingLogger();
    const ctx = buildTestApp({ logger });
    const client = await createClient(ctx.app).init();
    const email = 'g1@example.com';
    const bodies = [];
    const keep = (res) => (bodies.push(JSON.stringify(res.body ?? {})), res);

    keep(
      await client.post('/api/auth/register', {
        email,
        password: STRONG_PASSWORD,
        fullName: 'G One',
        role: 'STUDENT',
      }),
    );
    const verifyToken = ctx.lastEmailToken('VERIFY_EMAIL');
    keep(await client.post('/api/auth/verify-email', { token: verifyToken }));
    keep(await client.post('/api/auth/login', { email, password: STRONG_PASSWORD }));
    const refreshTokens = [client.cookie('pw_rt')];
    const accessTokens = [client.cookie('pw_at')];
    keep(await client.post('/api/auth/refresh'));
    refreshTokens.push(client.cookie('pw_rt'));
    keep(await client.get('/api/auth/me'));
    keep(await client.post('/api/auth/forgot-password', { email }));
    const resetToken = ctx.lastEmailToken('RESET_PASSWORD');
    keep(
      await client.post('/api/auth/reset-password', {
        token: resetToken,
        newPassword: OTHER_STRONG_PASSWORD,
      }),
    );
    keep(await client.post('/api/auth/login', { email, password: OTHER_STRONG_PASSWORD }));
    accessTokens.push(client.cookie('pw_at'));
    keep(
      await client.post('/api/auth/change-password', {
        currentPassword: OTHER_STRONG_PASSWORD,
        newPassword: STRONG_PASSWORD,
      }),
    );
    // Trigger a reuse event on the live session, which logs a security warning.
    const current = client.cookie('pw_rt');
    refreshTokens.push(current);
    keep(await client.post('/api/auth/refresh'));
    refreshTokens.push(client.cookie('pw_rt'));
    ctx.clock.advance(11_000);
    client.setCookie('pw_rt', current, '/api/auth');
    keep(await client.post('/api/auth/refresh'));

    const logs = text();
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).toContain('refresh_token_reuse');
    const secrets = [
      STRONG_PASSWORD,
      OTHER_STRONG_PASSWORD,
      verifyToken,
      resetToken,
      ...refreshTokens,
      ...accessTokens,
    ];
    for (const secret of secrets) expect(logs).not.toContain(secret);

    // G-03: no response body contains hashes or salts
    const all = bodies.join('\n');
    for (const key of ['passwordHash', 'tokenHash', 'salt', 'replacedByHash'])
      expect(all).not.toContain(key);
  });

  it('G-03b email jobs carry neither the email address nor a plaintext token', async () => {
    const ctx = buildTestApp();
    const client = await createClient(ctx.app).init();
    await client.post('/api/auth/register', {
      email: 'g3@example.com',
      password: STRONG_PASSWORD,
      fullName: 'G Three',
      role: 'STUDENT',
    });
    const job = ctx.emailQueue.jobs.at(-1);
    const token = ctx.lastEmailToken('VERIFY_EMAIL');
    expect(JSON.stringify(job)).not.toContain('g3@example.com');
    expect(JSON.stringify(job)).not.toContain(token);
    expect(Object.keys(job).sort()).toEqual(['sealedToken', 'template', 'userId']);
  });

  it('G-03c tokens are stored only as hashes', async () => {
    const ctx = buildTestApp();
    const client = await createClient(ctx.app).init();
    await client.post('/api/auth/register', {
      email: 'g4@example.com',
      password: STRONG_PASSWORD,
      fullName: 'G Four',
      role: 'STUDENT',
    });
    const token = ctx.lastEmailToken('VERIFY_EMAIL');
    const dump = JSON.stringify(
      await mongoose.connection.db.collection('authtokens').find().toArray(),
    );
    expect(dump).not.toContain(token);
  });
});
