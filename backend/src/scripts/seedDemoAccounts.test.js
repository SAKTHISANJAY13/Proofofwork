import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import mongoose from 'mongoose';
import { AuditLog, User } from '@proofwork/shared/models';
import { verifyPassword } from '../lib/passwords.js';
import { describeTarget, parseAccounts, targetProblem } from './seedDemoAccounts.js';

/** Runs the real CLI script as a child process against the test database. */
const script = fileURLToPath(new URL('./seedDemoAccounts.js', import.meta.url));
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

const STUDENT_PW = 'a long demo student passphrase 1';
const EMPLOYER_PW = 'a long demo employer passphrase 2';
const accounts = (...list) => JSON.stringify(list);
const student = {
  email: 'Demo.Student@Example.com',
  name: 'Demo Student',
  role: 'STUDENT',
  password: STUDENT_PW,
};
const employer = {
  email: 'demo.employer@example.com',
  name: 'Demo Employer',
  role: 'EMPLOYER',
  password: EMPLOYER_PW,
};

beforeAll(async () => {
  uri = inject('mongoUri').replace('/?', `/seed_demo_${Date.now()}?`);
  await mongoose.connect(uri);
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe('parseAccounts', () => {
  it('accepts valid accounts and normalizes the address', () => {
    const { accounts: parsed, problems } = parseAccounts(accounts(student));
    expect(problems).toBeUndefined();
    expect(parsed[0].email).toBe('demo.student@example.com');
  });

  it.each([
    ['not JSON', 'nope'],
    ['an empty list', '[]'],
    ['an administrator', accounts({ ...student, role: 'ADMIN' })],
    ['an unknown field', accounts({ ...student, status: 'ACTIVE' })],
    ['a bad address', accounts({ ...student, email: 'nope' })],
    ['a weak password', accounts({ ...student, password: 'short' })],
    ['a duplicate address', accounts(student, { ...employer, email: student.email })],
  ])('refuses %s', (_name, text) => {
    expect(parseAccounts(text).problems?.length).toBeGreaterThan(0);
  });

  it('never repeats a password in its problems', () => {
    const { problems } = parseAccounts(accounts({ ...student, password: 'password1' }));
    expect(problems.join()).not.toContain('password1');
  });
});

describe('describeTarget', () => {
  it.each([
    ['mongodb://127.0.0.1:27017/proofwork', 'proofwork', false],
    ['mongodb://u:p@localhost:27017/dev?replicaSet=rs0', 'dev', false],
    ['mongodb://[::1]:27017/x', 'x', false],
    ['mongodb://127.0.0.1:1/?replicaSet=rs', '', false],
    ['mongodb+srv://u:p@cluster0.abc.mongodb.net/proofwork?w=majority', 'proofwork', true],
    ['mongodb+srv://localhost/proofwork', 'proofwork', true],
    ['mongodb://a.example.net:27017,localhost:27017/db', 'db', true],
    ['mongodb://u:p@evil.example/localhost', 'localhost', true],
    ['mongodb://localhost.evil.example/db', 'db', true],
    ['not a uri', '', true],
    [undefined, '', true],
  ])('%s', (uri, database, remote) => {
    expect(describeTarget(uri)).toEqual({ database, remote });
  });
});

describe('targetProblem', () => {
  const ATLAS = 'mongodb+srv://api:s3cret-pw@cluster0.abc.mongodb.net/proofwork';
  const LOCAL = 'mongodb://127.0.0.1:27017/proofwork_dev';

  it('lets a local development database through with no flags', () => {
    expect(targetProblem({ nodeEnv: 'development', uri: LOCAL })).toBeNull();
    expect(targetProblem({ nodeEnv: 'test', uri: LOCAL })).toBeNull();
  });

  it('refuses a remote database even when NODE_ENV says development', () => {
    expect(targetProblem({ nodeEnv: 'development', uri: ATLAS })).toMatch(/--i-know/);
    expect(targetProblem({ nodeEnv: 'development', uri: ATLAS, iKnow: true })).toMatch(
      /--database/,
    );
  });

  it('refuses production even on a local address, until both are given', () => {
    expect(targetProblem({ nodeEnv: 'production', uri: LOCAL })).toMatch(/--i-know/);
    expect(targetProblem({ nodeEnv: 'production', uri: LOCAL, iKnow: true })).toMatch(/--database/);
  });

  it('refuses a database name that differs, in any case or with a prefix', () => {
    for (const database of ['proofwork_verify', 'Proofwork', 'proofwork ', 'proof', '']) {
      expect(targetProblem({ nodeEnv: 'production', uri: ATLAS, iKnow: true, database })).toMatch(
        /--database/,
      );
    }
  });

  it('allows it only with both flags and the matching name', () => {
    expect(
      targetProblem({ nodeEnv: 'production', uri: ATLAS, iKnow: true, database: 'proofwork' }),
    ).toBeNull();
  });

  it('cannot confirm a target that names no database', () => {
    expect(
      targetProblem({
        nodeEnv: 'production',
        uri: 'mongodb+srv://u:p@c.mongodb.net/',
        iKnow: true,
        database: '',
      }),
    ).toMatch(/names no database/);
  });

  it('never repeats the connection string or its password', () => {
    for (const args of [{}, { iKnow: true }, { iKnow: true, database: 'other' }]) {
      const message = targetProblem({ nodeEnv: 'development', uri: ATLAS, ...args });
      expect(message).not.toContain('s3cret-pw');
      expect(message).not.toContain('cluster0');
    }
  });
});

describe('seed:demo-accounts CLI', () => {
  it('creates verified accounts with hashed passwords and prints no password', async () => {
    const res = await run([], { stdin: accounts(student, employer) });
    expect(res.code, res.stderr).toBe(0);
    const created = await User.findOne({ email: 'demo.student@example.com' })
      .select('+passwordHash')
      .lean();
    expect(created).toMatchObject({ role: 'STUDENT', status: 'ACTIVE', fullName: 'Demo Student' });
    expect(created.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await verifyPassword(created.passwordHash, STUDENT_PW)).toBe(true);
    expect(await User.countDocuments({ role: 'EMPLOYER' })).toBe(1);
    expect(res.stdout + res.stderr).not.toContain(STUDENT_PW);
    expect(res.stdout + res.stderr).not.toContain(EMPLOYER_PW);
    expect(await AuditLog.countDocuments({ action: 'ADMIN_CREATED' })).toBe(0);
  });

  it('leaves an existing account unchanged on a rerun', async () => {
    const before = await User.findOne({ email: 'demo.student@example.com' })
      .select('+passwordHash')
      .lean();
    const res = await run([], {
      stdin: accounts({
        ...student,
        name: 'Someone Else',
        password: 'a different long passphrase 9',
      }),
    });
    expect(res.code, res.stderr).toBe(0);
    expect(res.stdout).toMatch(/Already exists/);
    const after = await User.findOne({ email: 'demo.student@example.com' })
      .select('+passwordHash')
      .lean();
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(after.fullName).toBe('Demo Student');
  });

  it('creates nothing if any account is invalid', async () => {
    const res = await run([], {
      stdin: accounts({ ...employer, email: 'second@example.com' }, { ...student, role: 'ADMIN' }),
    });
    expect(res.code).not.toBe(0);
    expect(await User.exists({ email: 'second@example.com' })).toBeNull();
  });

  it('refuses a terminal-less empty input', async () => {
    expect((await run([], { stdin: '' })).code).not.toBe(0);
  });

  it('refuses production without --i-know', async () => {
    const res = await run([], {
      stdin: accounts(employer),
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

  const remote = {
    NODE_ENV: 'production',
    COOKIE_SECURE: 'true',
    TRUST_PROXY: '1',
    FRONTEND_URL: 'https://app.example.test',
    MONGODB_URI: 'mongodb+srv://api:s3cret-pw@cluster.example.test/proofwork',
    REDIS_URL: 'rediss://:pw@redis.example.test',
  };

  it('refuses production with --i-know but without the matching --database', async () => {
    for (const args of [['--i-know'], ['--i-know', '--database', 'proofwork_verify']]) {
      const res = await run(args, { stdin: accounts(employer), env: remote });
      expect(res.code).not.toBe(0);
      expect(res.stderr).toMatch(/--database/);
      expect(res.stderr + res.stdout).not.toContain('s3cret-pw');
      expect(res.stderr + res.stdout).not.toContain('cluster.example.test');
    }
  });

  it('refuses a remote database named by a development environment', async () => {
    const res = await run([], {
      stdin: accounts(employer),
      env: { NODE_ENV: 'development', MONGODB_URI: remote.MONGODB_URI },
    });
    expect(res.code).not.toBe(0);
    expect(res.stderr).toMatch(/remote database/);
  });

  it('gets past the target check with both flags, then fails only on connecting', async () => {
    const res = await run(['--i-know', '--database', 'proofwork'], {
      stdin: accounts(employer),
      env: { ...remote, MONGODB_URI: 'mongodb://api:s3cret-pw@127.0.0.1:1/proofwork?tls=true' },
    });
    expect(res.stderr).not.toMatch(/--i-know|--database/);
    expect(res.stderr + res.stdout).not.toContain('s3cret-pw');
  });
});
