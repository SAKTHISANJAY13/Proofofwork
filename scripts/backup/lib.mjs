/**
 * Encrypted MongoDB backups around `mongodump` / `mongorestore`
 * (docs/backup-recovery.md). Failures are reported as fixed codes: a tool's output
 * can quote the connection string, so it is never kept or printed.
 *
 * A file is: "PWBK1" · 12-byte IV · AES-256-GCM ciphertext · 16-byte tag.
 */
import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
  readFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const MAGIC = Buffer.from('PWBK1');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const NAME = /^proofwork-(\d{8}T\d{6}Z)\.bak$/;
/** The retention promised in docs/deployment.md §6. */
export const RETENTION_MAX_DAYS = 30;

export class BackupError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function parseKey(value) {
  const key = Buffer.from(value ?? '', 'base64');
  if (key.length !== 32) throw new BackupError('KEY_INVALID');
  return key;
}

const stampOf = (date) =>
  date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
const dateOf = (name) => {
  const [, s] = NAME.exec(name);
  return new Date(
    `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`,
  );
};

async function sha256Of(path) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/** The URI goes to the tool in a private file, never on its command line. */
async function withToolConfig(uri, use) {
  const dir = await mkdtemp(join(tmpdir(), 'pwbk-'));
  try {
    const config = join(dir, 'tool.yaml');
    await writeFile(config, `uri: ${JSON.stringify(uri)}\n`, { mode: 0o600 });
    return await use(config);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function run(command, args, stdio) {
  const child = spawn(command, args, { stdio });
  const exited = new Promise((resolve) => {
    child.once('error', () => resolve('missing'));
    child.once('close', (code) => resolve(code));
  });
  return { child, exited };
}

/** Write one encrypted backup. Nothing under its final name until it is complete. */
export async function createBackup({ uri, dir, key, tool = 'mongodump', oplog = true, now }) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const name = `proofwork-${stampOf(now)}.bak`;
  const path = join(dir, name);
  const partial = `${path}.partial`;
  try {
    await withToolConfig(uri, async (config) => {
      const args = ['--config', config, '--gzip', '--archive', ...(oplog ? ['--oplog'] : [])];
      const { child, exited } = run(tool, args, ['ignore', 'pipe', 'ignore']);
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      let bytes = 0;
      await pipeline(
        async function* encrypted() {
          yield Buffer.concat([MAGIC, iv]);
          for await (const chunk of child.stdout ?? []) {
            bytes += chunk.length;
            yield cipher.update(chunk);
          }
          yield cipher.final();
          yield cipher.getAuthTag();
        },
        createWriteStream(partial, { mode: 0o600 }),
      );
      const code = await exited;
      if (code === 'missing') throw new BackupError('TOOL_MISSING');
      if (code !== 0) throw new BackupError('DUMP_FAILED');
      if (bytes === 0) throw new BackupError('DUMP_EMPTY');
    });
    await rename(partial, path);
  } catch (err) {
    await rm(partial, { force: true });
    throw err instanceof BackupError ? err : new BackupError('WRITE_FAILED');
  }
  const manifest = {
    name,
    createdAt: now.toISOString(),
    bytes: (await stat(path)).size,
    sha256: await sha256Of(path),
    oplog,
  };
  await writeFile(`${path}.json`, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return manifest;
}

/** Decrypt into `sink`. Throws unless every byte is authentic. */
async function decrypt(path, key, sink) {
  const { size } = await stat(path);
  const head = MAGIC.length + IV_BYTES;
  if (size <= head + TAG_BYTES) throw new BackupError('FILE_INVALID');
  const file = await open(path);
  const header = Buffer.alloc(head);
  const tag = Buffer.alloc(TAG_BYTES);
  try {
    await file.read(header, 0, head, 0);
    await file.read(tag, 0, TAG_BYTES, size - TAG_BYTES);
  } finally {
    await file.close();
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new BackupError('FILE_INVALID');
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length));
  decipher.setAuthTag(tag);
  try {
    await pipeline(
      createReadStream(path, { start: head, end: size - TAG_BYTES - 1 }),
      decipher,
      sink,
    );
  } catch {
    throw new BackupError('AUTHENTICATION_FAILED');
  }
}

const discard = () => new Writable({ write: (_chunk, _encoding, done) => done() });

/** The file is the one that was written, and opens with this key. */
export async function verifyBackup({ path, key }) {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(`${path}.json`, 'utf8'));
  } catch {
    throw new BackupError('MANIFEST_UNREADABLE');
  }
  if (manifest.sha256 !== (await sha256Of(path))) throw new BackupError('CHECKSUM_MISMATCH');
  await decrypt(path, key, discard());
  return manifest;
}

/**
 * Restore into a database the caller has checked is empty. The whole file is
 * authenticated first, so nothing altered ever reaches the server.
 */
export async function restoreBackup({ path, uri, key, tool = 'mongorestore' }) {
  const { oplog } = await verifyBackup({ path, key });
  await withToolConfig(uri, async (config) => {
    const args = ['--config', config, '--gzip', '--archive', ...(oplog ? ['--oplogReplay'] : [])];
    const { child, exited } = run(tool, args, ['pipe', 'ignore', 'ignore']);
    child.stdin?.on('error', () => {}); // the exit code says what happened
    const fed = child.stdin ? decrypt(path, key, child.stdin).catch(() => {}) : undefined;
    const code = await exited;
    await fed;
    if (code === 'missing') throw new BackupError('TOOL_MISSING');
    if (code !== 0) throw new BackupError('RESTORE_FAILED');
  });
}

export async function listBackups(dir) {
  const names = await readdir(dir).catch(() => []);
  return names.filter((name) => NAME.test(name)).sort();
}

/**
 * Remove backups older than the retention. The newest is always kept: if backups
 * have stopped, the last one must not disappear too. `check` reports that case.
 */
export async function pruneBackups({ dir, retentionDays, now }) {
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > RETENTION_MAX_DAYS) {
    throw new BackupError('RETENTION_INVALID');
  }
  const cutoff = now.getTime() - retentionDays * 86_400_000;
  const old = (await listBackups(dir)).slice(0, -1).filter((n) => dateOf(n).getTime() < cutoff);
  for (const name of old) {
    await rm(join(dir, name), { force: true });
    await rm(join(dir, `${name}.json`), { force: true });
  }
  return old;
}

/** For a monitor: is there an intact backup recent enough? */
export async function checkFreshness({ dir, key, maxAgeHours, now }) {
  const newest = (await listBackups(dir)).at(-1);
  if (!newest) throw new BackupError('NO_BACKUP');
  if (now.getTime() - dateOf(newest).getTime() > maxAgeHours * 3_600_000) {
    throw new BackupError('BACKUP_STALE');
  }
  return verifyBackup({ path: join(dir, newest), key });
}
