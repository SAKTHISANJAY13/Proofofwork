/**
 *   npm run backup -- create            write an encrypted backup, then prune old ones
 *   npm run backup -- check             fail unless a recent, intact backup exists
 *   npm run backup -- verify <file>
 *   npm run backup -- restore <file>    into an EMPTY, isolated database
 *
 * Settings come from the environment only; no .env file is read, so nothing here can
 * reach the development or live database by habit.
 *
 *   BACKUP_ENCRYPTION_KEY   32 bytes, base64. Keep it apart from the backups
 *   BACKUP_DIR              where the files are
 *   BACKUP_MONGODB_URI      create: the source, naming no database
 *   BACKUP_RESTORE_URI      restore: the target, naming no database
 *   BACKUP_RETENTION_DAYS   1–30 (30)       BACKUP_MAX_AGE_HOURS  (26)
 *   BACKUP_OPLOG            false for a server without an oplog (true)
 *   MONGODUMP, MONGORESTORE the tools, if not on PATH
 *
 * Every run prints one line of JSON. Exit 0 is the only success: a scheduler must
 * alert on anything else, and run `check` separately so a job that never ran shows.
 */
import { join, resolve } from 'node:path';
import {
  BackupError,
  checkFreshness,
  createBackup,
  parseKey,
  pruneBackups,
  restoreBackup,
  verifyBackup,
} from './lib.mjs';
import { assertEmptyServer } from './target.mjs';

/* eslint-disable no-console */
const { env } = process;
const [command, file] = process.argv.slice(2);

const need = (name) => {
  if (!env[name]) throw new BackupError(`${name}_MISSING`);
  return env[name];
};
const number = (name, fallback) => (env[name] ? Number(env[name]) : fallback);

async function main() {
  const key = parseKey(need('BACKUP_ENCRYPTION_KEY'));
  const now = new Date();
  if (command === 'create') {
    const dir = resolve(need('BACKUP_DIR'));
    const manifest = await createBackup({
      uri: need('BACKUP_MONGODB_URI'),
      dir,
      key,
      tool: env.MONGODUMP,
      oplog: env.BACKUP_OPLOG !== 'false',
      now,
    });
    await verifyBackup({ path: join(dir, manifest.name), key });
    const removed = await pruneBackups({
      dir,
      retentionDays: number('BACKUP_RETENTION_DAYS', 30),
      now,
    });
    return { name: manifest.name, bytes: manifest.bytes, pruned: removed.length };
  }
  if (command === 'check') {
    const { name, createdAt } = await checkFreshness({
      dir: resolve(need('BACKUP_DIR')),
      key,
      maxAgeHours: number('BACKUP_MAX_AGE_HOURS', 26),
      now,
    });
    return { name, createdAt };
  }
  if ((command === 'verify' || command === 'restore') && file) {
    const path = resolve(file);
    if (command === 'verify') return { name: (await verifyBackup({ path, key })).name };
    const uri = need('BACKUP_RESTORE_URI');
    await assertEmptyServer(uri);
    await restoreBackup({ path, uri, key, tool: env.MONGORESTORE });
    return { restored: true, next: 'docs/backup-recovery.md §4' };
  }
  throw new BackupError('USAGE');
}

try {
  console.log(JSON.stringify({ ok: true, command, ...(await main()) }));
} catch (err) {
  // A code only: other messages can quote the connection string.
  console.log(
    JSON.stringify({ ok: false, command, code: err instanceof BackupError ? err.code : 'FAILED' }),
  );
  process.exitCode = 1;
}
