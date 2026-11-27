import { MongoMemoryReplSet } from 'mongodb-memory-server';

/**
 * One in-memory MongoDB replica set for the whole test run (a replica set because
 * the auth code uses transactions). Each test file uses its own database on it.
 * The MongoDB binary is downloaded once on first run and cached.
 */
export default async function setup({ provide }) {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  provide('mongoUri', replSet.getUri());
  return async () => {
    await replSet.stop();
  };
}
