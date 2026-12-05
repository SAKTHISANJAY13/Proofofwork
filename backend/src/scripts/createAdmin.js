/**
 * Create an administrator account (S7: the ONLY way to create an admin).
 *
 *   npm run admin:create -- --email admin@example.com
 *
 * The password is read from the terminal without echo, or from stdin when piped
 * (never from a command-line argument, which would end up in shell history).
 * Refuses to run against production unless both NODE_ENV=production and --i-know
 * are given.
 */
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import mongoose from 'mongoose';
import { z } from 'zod';
import { AuditLog, User } from '@proofwork/shared/models';
import { AUDIT_ACTIONS, ROLES } from '@proofwork/shared/constants';
import { loadEnv } from '../config/env.js';
import { connectForScript } from './connectForScript.js';
import { hashPassword } from '../lib/passwords.js';
import { checkPassword } from '../modules/auth/passwordPolicy/index.js';

/* eslint-disable no-console */
const fail = (msg) => {
  console.error(`Error: ${msg}`);
  process.exit(1);
};

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string', default: 'ProofWork Admin' },
    'i-know': { type: 'boolean', default: false },
  },
});
const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email())
  .safeParse(values.email ?? '');
if (!email.success) fail('--email <address> is required and must be valid');

const env = loadEnv();
if (env.NODE_ENV === 'production' && !values['i-know']) {
  fail('Refusing to create an admin in production without --i-know');
}

function readPassword() {
  if (!process.stdin.isTTY) {
    return new Promise((resolve) => {
      let data = '';
      process.stdin
        .on('data', (d) => (data += d))
        .on('end', () => resolve(data.replace(/\r?\n$/, '')));
    });
  }
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => {
      if (s.includes('Password')) process.stdout.write(s); // hide typed characters
    };
    rl.question('Password (hidden): ', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

const password = await readPassword();
const policy = checkPassword(password, { email: email.data });
if (!policy.ok) fail(policy.reason);

// The unique email index backs the check below.
await connectForScript(env.MONGODB_URI, { requires: [User] });
try {
  if (await User.exists({ email: email.data })) fail('A user with this email already exists');
  const now = new Date();
  await User.create({
    email: email.data,
    passwordHash: await hashPassword(password),
    fullName: values.name,
    role: ROLES.ADMIN,
    emailVerifiedAt: now,
  });
  await AuditLog.create({ action: AUDIT_ACTIONS.ADMIN_CREATED, role: ROLES.ADMIN, at: now });
  console.log(`Admin created: ${email.data}`);
} finally {
  await mongoose.disconnect();
}
