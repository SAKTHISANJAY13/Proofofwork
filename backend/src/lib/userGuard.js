import { User } from '@proofwork/shared/models';
import { USER_STATUS } from '@proofwork/shared/constants';
import { AppError } from './AppError.js';

/**
 * Concurrency guards. They all write to a user's own document, so a transaction that
 * uses one write-conflicts with an account deletion running at the same time (which
 * deletes that document), and with anything else that writes it, such as a password
 * change. MongoDB makes one of the two retry, and the retry sees the other's
 * committed result.
 */

/**
 * Write the user's document inside a transaction, only if it still matches. Returns
 * false (and writes nothing) if the account is gone or no longer matches.
 *
 * @param {object} [options]
 * @param {object} [options.match] extra conditions the account must still meet
 * @param {object} [options.set] fields to change in the same write
 */
export async function lockUser(userId, session, { match = {}, set } = {}) {
  const { matchedCount } = await User.updateOne(
    { ...match, _id: userId },
    // The counter makes this a real write even when `set` changes nothing.
    { $inc: { dataVersion: 1 }, ...(set && { $set: set }) },
    { session },
  );
  return matchedCount === 1;
}

/**
 * Called FIRST inside every transaction that creates or overwrites a user's data
 * (removals don't need it: they can't create anything). If the account is gone (or
 * suspended), nothing is written.
 */
export async function guardActiveUser(userId, session) {
  if (!(await lockUser(userId, session, { match: { status: USER_STATUS.ACTIVE } }))) {
    throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
  }
}

/**
 * Concurrency guard for a transaction that records an email address which may belong
 * to an account (an invitation). Account deletion erases such records, but one
 * inserted while the deletion is running is invisible to it. Writing the account's
 * own document makes the two conflict:
 *   - this transaction commits first → the deletion conflicts when it removes the
 *     user, is retried, and the retry sees and erases the new record;
 *   - the deletion removed the user first → this transaction retries until that has
 *     committed, and then there is no account.
 * It does nothing for an address without an account, so callers must behave the same
 * either way (no hint about who has an account).
 */
export async function guardAccountByEmail(email, session) {
  await User.updateOne({ email }, { $inc: { dataVersion: 1 } }, { session, timestamps: false });
}
