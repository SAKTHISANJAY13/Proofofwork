import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { inject } from 'vitest';
import { AuditLog, User } from '@proofwork/shared/models';
import { verifyPassword } from '../lib/passwords.js';

/** Runs the real CLI script as a child process against the test database. */
const script = fileURLToPath(new URL('./createAdmin.js', import.meta.url));
let uri;

function run(args, { stdin = '', env = {} } = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [script, ...args],
      {
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'test',
          FRONTEND_URL: 'http://localhost:5173',
          MONGODB_URI: uri,
          REDIS_URL: 'redis://unused:6379',
          JWT_ACCESS_SECRET: randomBytes(48).toString('base64url'),
          CSRF_SECRET: randomBytes(48).toString('base64url'),
          TOKEN_HMAC_SECRET: randomBytes(48).toString('base64url'),
          JOB_PAYLOAD_KEY: randomBytes(32).toString('base64'),
          ...env,
        },
      },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }),
    );
    child.stdin.end(stdin);
  });
}

beforeAll(async () => {
  uri = inject('mongoUri').replace('/?', `/admin_cli_${Date.now()}?`);
  await mongoose.connect(uri);
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe('admin:create CLI (S7)', () => {
  it('creates a verified ADMIN with a hashed password and an audit entry', async () => {
    const pw = 'admin passphrase for tests';
    const res = await run(['--email', 'Root@Example.com'], { stdin: `${pw}\n` });
    expect(res.code, res.stderr).toBe(0);
    const admin = await User.findOne({ email: 'root@example.com' }).select('+passwordHash').lean();
    expect(admin).toMatchObject({ role: 'ADMIN', status: 'ACTIVE' });
    expect(admin.emailVerifiedAt).toBeInstanceOf(Date);
    expect(admin.passwordHash).not.toContain(pw);
    expect(await verifyPassword(admin.passwordHash, pw)).toBe(true);
    expect(await AuditLog.countDocuments({ action: 'ADMIN_CREATED' })).toBe(1);
    expect(res.stdout).not.toContain(pw);
  });

  it('rejects weak passwords, duplicates and a missing email', async () => {
    expect((await run(['--email', 'weak@example.com'], { stdin: 'short\n' })).code).not.toBe(0);
    expect(
      (await run(['--email', 'root@example.com'], { stdin: 'another admin passphrase\n' })).stderr,
    ).toMatch(/already exists/);
    expect((await run([], { stdin: 'whatever passphrase\n' })).code).not.toBe(0);
  });

  it('refuses production without --i-know', async () => {
    const res = await run(['--email', 'prod@example.com'], {
      stdin: 'production admin passphrase\n',
      // A configuration production accepts; the script refuses before connecting.
      env: {
        NODE_ENV: 'production',
        COOKIE_SECURE: 'true',
        TRUST_PROXY: '1',
        FRONTEND_URL: 'https://app.example.test',
        MONGODB_URI: 'mongodb+srv://api:pw@cluster.example.test/proofwork',
        REDIS_URL: 'rediss://:pw@redis.example.test',
      },
    });
    expect(res.code).not.toBe(0);
    expect(res.stderr).toMatch(/--i-know/);
  });
});
