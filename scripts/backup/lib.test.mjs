/** `npm run test:scripts`. The database tools are stood in for by small scripts. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  checkFreshness,
  createBackup,
  parseKey,
  pruneBackups,
  restoreBackup,
  verifyBackup,
} from './lib.mjs';

const key = randomBytes(32);
const URI = 'mongodb://backup:SECRET_PASSWORD@db.invalid:27017/';
const PAYLOAD = 'PRIVATE_RECORD '.repeat(20_000);
let root;
let n = 0;

const folder = () => join(root, `d${(n += 1)}`);
async function tool(body) {
  const path = join(root, `tool${(n += 1)}.mjs`);
  await writeFile(path, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  return path;
}
const day = (d) => new Date(Date.UTC(2026, 0, d, 3, 0, 0));
const code = (expected) => (err) => err.code === expected;

before(async () => (root = await mkdtemp(join(tmpdir(), 'pwbk-test-'))));
after(() => rm(root, { recursive: true, force: true }));

const dumper = () => tool(`process.stdout.write(${JSON.stringify(PAYLOAD)});`);

describe('backups', () => {
  it('writes an encrypted file that verifies and restores byte for byte', async () => {
    const dir = folder();
    const argsFile = join(root, 'args.json');
    const received = join(root, 'received');
    const dump = await tool(
      `import { writeFileSync } from 'node:fs';
       writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
       process.stdout.write(${JSON.stringify(PAYLOAD)});`,
    );
    const manifest = await createBackup({ uri: URI, dir, key, tool: dump, now: day(1) });
    const path = join(dir, manifest.name);

    assert.ok(!(await readFile(path)).includes('PRIVATE_RECORD'));
    assert.ok(!(await readFile(argsFile, 'utf8')).includes('SECRET_PASSWORD'));
    assert.equal((await verifyBackup({ path, key })).sha256, manifest.sha256);

    const restore = await tool(
      `import { createWriteStream } from 'node:fs';
       process.stdin.pipe(createWriteStream(${JSON.stringify(received)}));`,
    );
    await restoreBackup({ path, uri: URI, key, tool: restore });
    assert.equal(await readFile(received, 'utf8'), PAYLOAD);
  });

  it('refuses an altered file and a wrong key, before any restore starts', async () => {
    const dir = folder();
    const { name } = await createBackup({ uri: URI, dir, key, tool: await dumper(), now: day(1) });
    const path = join(dir, name);
    await assert.rejects(
      verifyBackup({ path, key: randomBytes(32) }),
      code('AUTHENTICATION_FAILED'),
    );
    const bytes = await readFile(path);
    bytes[40] ^= 1;
    await writeFile(path, bytes);
    // A restore tool that would fail differently if it were ever started.
    await assert.rejects(
      restoreBackup({ path, uri: URI, key, tool: '/nonexistent' }),
      code('CHECKSUM_MISMATCH'),
    );
  });

  it('leaves no file behind when the dump fails, and reports only a code', async () => {
    const dir = folder();
    const failing = await tool(
      `process.stdout.write('half'); process.stderr.write('${URI}'); process.exit(1);`,
    );
    const empty = await tool('');
    for (const [dump, expected] of [
      [failing, 'DUMP_FAILED'],
      [empty, 'DUMP_EMPTY'],
      ['/nonexistent', 'TOOL_MISSING'],
    ]) {
      await assert.rejects(
        createBackup({ uri: URI, dir, key, tool: dump, now: day(1) }),
        (err) => err.code === expected && !err.message.includes('SECRET'),
      );
      assert.deepEqual(await readdir(dir), []);
    }
  });

  it('prunes by age but never the newest, and only its own files', async () => {
    const dir = folder();
    const dump = await dumper();
    for (const d of [1, 2, 20]) {
      await createBackup({ uri: URI, dir, key, tool: dump, now: day(d) });
    }
    await writeFile(join(dir, 'notes.txt'), 'mine');
    const removed = await pruneBackups({
      dir,
      retentionDays: 30,
      now: new Date(Date.UTC(2026, 1, 5)),
    });
    assert.equal(removed.length, 2);
    const left = await readdir(dir);
    assert.deepEqual(left.sort(), [
      'notes.txt',
      'proofwork-20260120T030000Z.bak',
      'proofwork-20260120T030000Z.bak.json',
    ]);
    // Long after: the only backup is still there, and `check` says it is stale.
    const later = day(400);
    assert.deepEqual(await pruneBackups({ dir, retentionDays: 1, now: later }), []);
    await assert.rejects(
      checkFreshness({ dir, key, maxAgeHours: 26, now: later }),
      code('BACKUP_STALE'),
    );
    await assert.rejects(
      checkFreshness({ dir: folder(), key, maxAgeHours: 26, now: later }),
      code('NO_BACKUP'),
    );
    assert.ok(await checkFreshness({ dir, key, maxAgeHours: 26, now: day(20) }));
  });

  it('rejects a bad key and a retention beyond what is promised', async () => {
    assert.throws(() => parseKey('short'), code('KEY_INVALID'));
    await assert.rejects(
      pruneBackups({ dir: folder(), retentionDays: 31, now: day(1) }),
      code('RETENTION_INVALID'),
    );
  });
});
