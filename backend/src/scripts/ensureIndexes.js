/**
 * The authoritative index operation: run it on every deploy.
 *
 *   npm run db:indexes                    # create what is missing; drop nothing
 *   npm run db:indexes -- --check         # report differences; write nothing
 *   npm run db:indexes -- --drop-stale    # also drop or replace what the models don't declare
 *
 * Safe to repeat. Exits 1 if an index could not be created (or, with --check, is
 * missing). Dropping is deliberate and separate, so that running an older release
 * can't remove a newer one's indexes. With --drop-stale, an index is dropped before
 * its replacement is built: run --check first.
 */
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import * as models from '@proofwork/shared/models';
import { loadEnv } from '../config/env.js';

/* eslint-disable no-console */
let options;
try {
  ({ values: options } = parseArgs({
    options: {
      check: { type: 'boolean', default: false },
      'drop-stale': { type: 'boolean', default: false },
    },
  }));
  if (options.check && options['drop-stale']) throw new Error('Use only one option');
} catch {
  console.error('Usage: npm run db:indexes [-- --check | --drop-stale]');
  process.exit(2);
}

/** Index keys and names only: neither holds stored data. */
const describe = (index) =>
  typeof index === 'string' ? index : JSON.stringify(Array.isArray(index) ? index[0] : index);
const list = (indexes) => indexes.map(describe).join(', ');

const env = loadEnv();
await mongoose.connect(env.MONGODB_URI, {
  serverSelectionTimeoutMS: 5000,
  autoIndex: false,
  autoCreate: false,
});
try {
  for (const [name, model] of Object.entries(models)) {
    try {
      if (options.check) {
        const { toCreate, toDrop } = await model.diffIndexes();
        if (toCreate.length) process.exitCode = 1;
        const notes = [
          toCreate.length && `missing: ${list(toCreate)}`,
          toDrop.length && `not declared by the models: ${list(toDrop)}`,
        ].filter(Boolean);
        console.log(`${name}: ${notes.join('; ') || 'indexes in sync'}`);
      } else if (options['drop-stale']) {
        const dropped = await model.syncIndexes();
        const note = dropped.length ? ` (dropped: ${dropped.join(', ')})` : '';
        console.log(`${name}: indexes in sync${note}`);
      } else {
        await model.createIndexes();
        const { toDrop } = await model.diffIndexes();
        const note = toDrop.length ? ` (left in place, not declared: ${list(toDrop)})` : '';
        console.log(`${name}: indexes created${note}`);
      }
    } catch (err) {
      // Not err.message: a duplicate-key message quotes stored values.
      console.error(`${name}: FAILED (${err.codeName ?? err.name})`);
      process.exitCode = 1;
    }
  }
} finally {
  await mongoose.disconnect();
}
