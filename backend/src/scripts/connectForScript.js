/**
 * How maintenance scripts connect. Mongoose's automatic indexing is off, so a script
 * never builds collections or indexes just because it loaded a model: that is
 * `npm run db:indexes`. A script names the models whose unique indexes it relies on to
 * rule out duplicates; only those are created, before it writes anything. Nothing is
 * dropped or replaced, and a script that can't have its indexes does not run.
 */
import mongoose from 'mongoose';
import { loggableError } from '@proofwork/shared/logging';

export async function connectForScript(uri, { requires }) {
  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 5000,
    autoIndex: false,
    autoCreate: false,
  });
  for (const model of requires) {
    try {
      await model.createIndexes();
    } catch (err) {
      await mongoose.disconnect();
      // Not err.message: a duplicate-key message quotes stored values.
      throw loggableError(
        `${model.modelName} indexes could not be created (${err.codeName ?? err.name}). ` +
          'Nothing was changed. See npm run db:indexes -- --check',
      );
    }
  }
}
