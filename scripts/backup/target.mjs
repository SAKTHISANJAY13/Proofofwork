/** A restore only goes into a server that holds nothing, so it can't overwrite data. */
import mongoose from 'mongoose';
import { BackupError } from './lib.mjs';

const OWN = new Set(['admin', 'local', 'config']);

export async function assertEmptyServer(uri) {
  const connection = mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    await connection.asPromise();
    const { databases } = await connection.db.admin().listDatabases();
    for (const { name } of databases) {
      if (OWN.has(name)) continue;
      const collections = await connection.useDb(name).db.listCollections().toArray();
      if (collections.length) throw new BackupError('TARGET_NOT_EMPTY');
    }
  } catch (err) {
    throw err instanceof BackupError ? err : new BackupError('TARGET_UNREACHABLE');
  } finally {
    await connection.close().catch(() => {});
  }
}
