import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

/**
 * Runs the real CLI script as a child process against its own empty database. This
 * file imports no model and uses the driver alone, so every collection and index
 * found afterwards was made by the script (or seeded below).
 */
const script = fileURLToPath(new URL('./rebuildEvidence.js', import.meta.url));
const { MongoClient, ObjectId } = mongoose.mongo;
const studentId = new ObjectId();
let uri;
let client;
let db;

function run(args = []) {
  return new Promise((resolve) => {
    execFile(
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
        },
      },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }),
    );
  });
}

/** Each collection with its indexes, other than the one on `_id`. */
async function schema() {
  const found = {};
  for (const { name } of await db.listCollections().toArray()) {
    const indexes = await db.collection(name).indexes();
    found[name] = indexes
      .filter((index) => index.name !== '_id_')
      .map((index) => `${index.name}${index.unique ? ' unique' : ''}`)
      .sort();
  }
  return found;
}

beforeAll(async () => {
  uri = inject('mongoUri').replace('/?', `/rebuild_cli_${Date.now()}?`);
  client = await MongoClient.connect(uri);
  db = client.db();
});
beforeEach(async () => {
  await db.dropDatabase();
  await db.collection('users').insertOne({ _id: studentId, dataVersion: 0 });
  await db.collection('submissions').insertOne({ studentId, state: 'COMPLETED' });
});
afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

describe('evidence:rebuild CLI', () => {
  it.each([
    ['everyone', []],
    ['one student', ['--student', String(studentId)]],
  ])('marks %s and creates no unrelated collection or index', async (_name, args) => {
    const res = await run(args);
    expect(res.code, res.stderr).toBe(0);
    expect(res.stdout).toContain('Marked 1 student(s)');

    const found = await schema();
    expect(Object.keys(found).sort()).toEqual([
      'auditlogs',
      'evidencestates',
      'skillevidences',
      'submissions',
      'users',
    ]);
    // Written to, but their indexes are left to `npm run db:indexes`.
    expect(found.users).toEqual([]);
    expect(found.submissions).toEqual([]);
    expect(found.auditlogs).toEqual([]);
    // The two it asks for, which rule out duplicate rows.
    expect(found.evidencestates.some((index) => index.endsWith(' unique'))).toBe(true);
    expect(found.skillevidences.some((index) => index.endsWith(' unique'))).toBe(true);
  });
});
