import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import * as models from '@proofwork/shared/models';

/**
 * Runs the real CLI scripts against their own empty database. The test inspects it
 * with the driver alone, so every collection and index found was made by a script
 * (or seeded here).
 */
const { MongoClient } = mongoose.mongo;
let uri;
let client;
let db;

function run(script, { args = [], input } = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [fileURLToPath(new URL(script, import.meta.url)), ...args],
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
        },
      },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }),
    );
    child.stdin.end(input);
  });
}

const ensureIndexes = (...args) => run('./ensureIndexes.js', { args });
const createAdmin = () =>
  run('./createAdmin.js', {
    args: ['--email', 'admin@example.test'],
    input: 'correct horse battery staple\n',
  });

/** Each collection that has indexes besides `_id`, with their names. */
async function indexes() {
  const found = {};
  for (const { name } of await db.listCollections().toArray()) {
    const names = (await db.collection(name).indexes())
      .filter((index) => index.name !== '_id_')
      .map((index) => `${index.name}${index.unique ? ' unique' : ''}`)
      .sort();
    if (names.length) found[name] = names;
  }
  return found;
}

const twice = (email) => db.collection('users').insertMany([{ email }, { email }]);

beforeAll(async () => {
  uri = inject('mongoUri').replace('/?', `/script_indexes_${Date.now()}?`);
  client = await MongoClient.connect(uri);
  db = client.db();
});
beforeEach(() => db.dropDatabase());
afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

describe('db:indexes', () => {
  // Without the trailing `--`, npm drops `--check` and the root command writes instead.
  it('gets its options through from the repository root', () => {
    const root = new URL('../../../package.json', import.meta.url);
    expect(JSON.parse(readFileSync(root, 'utf8')).scripts['db:indexes']).toMatch(/ --$/);
  });

  it('--check on an empty database reports what is missing and writes nothing', async () => {
    const res = await ensureIndexes('--check');
    expect(res.code).toBe(1);
    expect(res.stdout).toContain('User: missing:');
    expect(await db.listCollections().toArray()).toEqual([]);
  });

  it('creates every declared index, and repeating it changes nothing', async () => {
    expect((await ensureIndexes()).code).toBe(0);
    const first = await indexes();
    expect(first.users).toContain('email_1 unique');

    const again = await ensureIndexes();
    expect(again.code, again.stderr).toBe(0);
    expect(await indexes()).toEqual(first);

    const check = await ensureIndexes('--check');
    expect(check.code, check.stdout).toBe(0);
    for (const name of Object.keys(models)) {
      expect(check.stdout).toContain(`${name}: indexes in sync`);
    }
  });

  it('keeps an undeclared index unless told to drop it', async () => {
    await db.collection('users').createIndex({ lastLoginAt: 1 }, { name: 'by_hand' });

    const kept = await ensureIndexes();
    expect(kept.code).toBe(0);
    expect(kept.stdout).toContain('left in place, not declared: by_hand');
    expect((await indexes()).users).toContain('by_hand');

    expect((await ensureIndexes('--drop-stale')).stdout).toContain('dropped: by_hand');
    expect((await indexes()).users).not.toContain('by_hand');
  });

  it('fails on data that breaks a unique index, without printing it or stopping', async () => {
    await twice('twice@example.test');
    const res = await ensureIndexes();
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('User: FAILED (DuplicateKey)');
    expect(res.stdout + res.stderr).not.toContain('twice@example.test');
    expect((await indexes()).skills).toContain('slug_1 unique');
    expect(await db.collection('users').countDocuments()).toBe(2);
  });
});

describe('maintenance scripts create only the indexes they rely on, and drop none', () => {
  it.each([
    ['seed:skills', () => run('./seedSkills.js'), ['skills']],
    ['admin:create', createAdmin, ['users']],
    ['db:reconcile-claims', () => run('./reconcileClaimCounts.js'), ['studentprofiles']],
    [
      'seed:challenges',
      async () => {
        await run('./seedSkills.js');
        await db.collection('skills').dropIndexes();
        return run('./seedChallenges.js', {
          args: ['--dir', fileURLToPath(new URL('./seed/challenges-demo', import.meta.url))],
        });
      },
      ['challenges', 'challengetestcases', 'challengeversions'],
    ],
  ])('%s', async (_name, script, collections) => {
    await db.collection('auditlogs').createIndex({ role: 1 }, { name: 'by_hand' });
    const res = await script();
    expect(res.code, res.stderr).toBe(0);
    const found = await indexes();
    expect(found.auditlogs).toEqual(['by_hand']);
    delete found.auditlogs;
    expect(Object.keys(found).sort()).toEqual(collections);
  });

  it('does not write when an index it relies on cannot be built', async () => {
    await twice('twice@example.test');
    const res = await createAdmin();
    expect(res.code).not.toBe(0);
    expect(res.stderr).toContain('User indexes could not be created');
    expect(res.stdout + res.stderr).not.toContain('twice@example.test');
    expect(await db.collection('users').countDocuments()).toBe(2);
  });
});
