/**
 * Create/sync every index defined in the shared models.
 *   npm run db:indexes
 * Production runs this once per deploy instead of relying on Mongoose autoIndex.
 */
import mongoose from 'mongoose';
import * as models from '@proofwork/shared/models';
import { loadEnv } from '../config/env.js';

const env = loadEnv();
await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5000, autoIndex: false });
for (const [name, model] of Object.entries(models)) {
  const dropped = await model.syncIndexes();
  const note = dropped.length ? ` (dropped: ${dropped.join(', ')})` : '';
  console.log(`${name}: indexes in sync${note}`); // eslint-disable-line no-console
}
await mongoose.disconnect();
