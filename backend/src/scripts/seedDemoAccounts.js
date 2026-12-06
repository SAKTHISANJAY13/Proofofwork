/**
 * Create pre-verified demo accounts (a student and an employer) for the hosted demo.
 *
 *   npm run seed:demo-accounts -- [--i-know --database <name>] < accounts.json
 *
 * The accounts, with their passwords, are read as JSON from stdin and nowhere else:
 * never from an argument (shell history) and never from a file in this repository.
 * Keep the JSON in a password manager or a file outside the repo; docs/hosted-demo.md
 * shows the shape. Nothing here has a default password.
 *
 *   - Only STUDENT and EMPLOYER. An administrator is made only by `admin:create` (S7).
 *   - Adds only: an address that already exists is skipped, never changed, so a rerun
 *     cannot reset someone's password or overwrite their work.
 *   - Each password must pass the same policy as sign-up.
 *   - Refuses a production or remote database unless you confirm the target: --i-know
 *     AND --database <name>, which must equal the database named in MONGODB_URI. A
 *     remote database is any address that is not this machine (so an Atlas string is
 *     caught even if NODE_ENV says development). The check runs before any connection
 *     and prints only the database name, never the connection string.
 *   - Passwords are never printed.
 *
 * "Verified" means the address is marked verified without an email being sent: the
 * hosted demo has email delivery off. Use addresses you control or reserved example
 * domains (RFC 2606): a real person's address would be put in the database without
 * their consent.
 */
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { z } from 'zod';
import { loggableError } from '@proofwork/shared/logging';
import { User } from '@proofwork/shared/models';
import { ROLES } from '@proofwork/shared/constants';
import { loadEnv } from '../config/env.js';
import { connectForScript } from './connectForScript.js';
import { hashPassword } from '../lib/passwords.js';
import { checkPassword } from '../modules/auth/passwordPolicy/index.js';

const accountSchema = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email()),
    name: z.string().trim().min(1).max(100),
    role: z.enum([ROLES.STUDENT, ROLES.EMPLOYER]),
    password: z.string().min(1).max(256),
  })
  .strict();
const inputSchema = z.array(accountSchema).min(1).max(20);

/**
 * Checks the JSON before anything is written. Returns problems that name the position
 * and the field but never a value, so a password cannot end up in output.
 */
export function parseAccounts(text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { problems: ['stdin is not valid JSON'] };
  }
  const parsed = inputSchema.safeParse(json);
  if (!parsed.success) {
    return {
      problems: parsed.error.issues.map(
        (issue) => `${issue.path.length ? issue.path.join('.') : 'input'}: ${issue.message}`,
      ),
    };
  }
  const problems = [];
  const seen = new Set();
  parsed.data.forEach((account, index) => {
    if (seen.has(account.email)) problems.push(`${index}.email: duplicate address`);
    seen.add(account.email);
    const policy = checkPassword(account.password, { email: account.email });
    if (!policy.ok) problems.push(`${index}.password: ${policy.reason}`);
  });
  return problems.length ? { problems } : { accounts: parsed.data };
}

/** Adds the accounts that don't exist yet. Returns what happened to each address. */
export async function seedAccounts(accounts, now = new Date()) {
  const results = [];
  for (const { email, name, role, password } of accounts) {
    if (await User.exists({ email })) {
      results.push({ email, outcome: 'exists' });
      continue;
    }
    try {
      await User.create({
        email,
        passwordHash: await hashPassword(password),
        fullName: name,
        role,
        emailVerifiedAt: now,
      });
      results.push({ email, outcome: 'created' });
    } catch (err) {
      // The unique index decides a race. Anything else says nothing about the values.
      if (err?.code === 11000) results.push({ email, outcome: 'exists' });
      else throw loggableError(`could not create an account (${err?.name ?? 'error'})`);
    }
  }
  return results;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Where the connection string points, without ever returning the string itself (it
 * holds a password). `remote` is true for anything but this machine, and for every
 * `mongodb+srv` address (those are always DNS names of hosted clusters).
 */
export function describeTarget(uri) {
  const match = /^(mongodb(?:\+srv)?):\/\/([^/?]*)\/?([^?]*)/.exec(uri ?? '');
  if (!match) return { database: '', remote: true };
  const [, scheme, authority, path] = match;
  const hosts = authority
    .slice(authority.lastIndexOf('@') + 1)
    .split(',')
    .map((host) => host.replace(/:\d+$/, '').toLowerCase());
  const local = scheme === 'mongodb' && hosts.every((host) => LOCAL_HOSTS.has(host));
  return { database: decodeURIComponent(path), remote: !local };
}

/**
 * Is it allowed to write to this target? Production and remote databases need both
 * --i-know and --database naming the very database in the connection string, so a
 * wrong or stale MONGODB_URI cannot be seeded by a habit-typed flag. Returns the reason
 * it is refused, or null. Never includes the connection string.
 */
export function targetProblem({ nodeEnv, uri, iKnow, database }) {
  const target = describeTarget(uri);
  if (nodeEnv !== 'production' && !target.remote) return null;
  const where = nodeEnv === 'production' ? 'production' : 'a remote database';
  if (!iKnow) return `Refusing to seed accounts in ${where} without --i-know`;
  if (!target.database) return 'MONGODB_URI names no database, so the target cannot be confirmed';
  if (database !== target.database) {
    return `Refusing: --database must be given and equal the database in MONGODB_URI ("${target.database}")`;
  }
  return null;
}

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

/* eslint-disable no-console */
async function main() {
  const fail = (message) => {
    console.error(`Error: ${message}`);
    process.exit(1);
  };
  const { values } = parseArgs({
    options: {
      'i-know': { type: 'boolean', default: false },
      database: { type: 'string' },
    },
  });
  const env = loadEnv();
  const problem = targetProblem({
    nodeEnv: env.NODE_ENV,
    uri: env.MONGODB_URI,
    iKnow: values['i-know'],
    database: values.database,
  });
  if (problem) fail(problem);
  if (process.stdin.isTTY) fail('Pipe the accounts JSON in (see docs/hosted-demo.md)');

  const { accounts, problems } = parseAccounts(await readStdin());
  if (problems) fail(`nothing was created.\n  ${problems.join('\n  ')}`);

  await connectForScript(env.MONGODB_URI, { requires: [User] });
  try {
    for (const { email, outcome } of await seedAccounts(accounts)) {
      console.log(
        `${outcome === 'created' ? 'Created' : 'Already exists, left unchanged'}: ${email}`,
      );
    }
  } finally {
    await mongoose.disconnect();
  }
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
