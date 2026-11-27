import mongoose from 'mongoose';

/**
 * Run `fn(session)` in a MongoDB transaction and return its result.
 *
 * The driver's withTransaction() retries the whole callback on transient errors,
 * for example a write conflict when two requests update the same document at the
 * same time. So `fn` must be safe to run again: it must not keep state from a
 * previous attempt outside the transaction.
 */
export async function withTransaction(fn) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}
