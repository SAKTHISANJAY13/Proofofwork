/**
 * Marking students for recalculation, shared by the API, the rebuild command and the
 * worker. Nothing here calculates or sets a status: it only asks the evidence loop to.
 */
import mongoose from 'mongoose';
import {
  EVIDENCE_REBUILD_BATCH,
  EVIDENCE_REBUILD_STATUS,
  SUBMISSION_STATE,
} from '../constants/index.js';
import { EvidenceRebuild } from '../models/EvidenceRebuild.js';
import { EvidenceState } from '../models/EvidenceState.js';
import { Submission } from '../models/Submission.js';
import { User } from '../models/User.js';
import { isFirstMarkRace, requestRecalculation } from './mark.js';

async function inTransaction(fn) {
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

/** Writing the account's own document orders this against its deletion. */
const holdAccount = async (userId, session) =>
  (await User.updateOne({ _id: userId }, { $inc: { dataVersion: 1 } }, { session }))
    .matchedCount === 1;

/**
 * Mark one student, only while the account exists, so a deletion can't be followed
 * by a new state. `record` runs in the same transaction: anything it writes that
 * names the student is there for a later deletion to clear.
 *
 * @param {unknown} studentId
 * @param {{ now: Date, record?: (session: object) => Promise<unknown> }} options
 * @returns {Promise<boolean>} false: no such account
 */
export async function markStudentForRecalculation(studentId, { now, record }) {
  const once = () =>
    inTransaction(async (session) => {
      if (!(await holdAccount(studentId, session))) return false;
      await requestRecalculation(studentId, { now, session });
      await record?.(session);
      return true;
    });
  try {
    return await once();
  } catch (err) {
    // A result created the student's first state at the same moment.
    if (!isFirstMarkRace(err)) throw err;
    return once();
  }
}

/** How many students have a graded submission or evidence state. */
export async function countStudentsWithResults() {
  const [graded, known] = await Promise.all([
    Submission.distinct('studentId', { state: SUBMISSION_STATE.COMPLETED }),
    EvidenceState.distinct('studentId'),
  ]);
  return new Set([...graded, ...known].map(String)).size;
}

/** The next `limit` such students after `after`, in id order. */
async function studentsAfter(after, limit) {
  const later = after ? { studentId: { $gt: after } } : {};
  const [graded, known] = await Promise.all([
    Submission.aggregate([
      { $match: { state: SUBMISSION_STATE.COMPLETED, ...later } },
      { $group: { _id: '$studentId' } },
      { $sort: { _id: 1 } },
      { $limit: limit },
    ]),
    EvidenceState.find(later, { studentId: 1 }).sort({ studentId: 1 }).limit(limit).lean(),
  ]);
  const ids = new Map(
    [...graded.map((g) => g._id), ...known.map((s) => s.studentId)].map((id) => [String(id), id]),
  );
  return [...ids.keys()]
    .sort()
    .slice(0, limit)
    .map((key) => ids.get(key));
}

/**
 * Save a batch's progress, only if nobody else has since: two workers on the same
 * batch count it once. The cursor is an account id, so the account is held while it
 * is stored (a deletion then clears it).
 */
function saveProgress(job, { ids, marked, failed, done, now }) {
  return inTransaction(async (session) => {
    let cursor = null;
    if (!done) {
      cursor = ids.at(-1);
      for (let i = ids.length - 1; i >= 0; i -= 1) {
        if (await holdAccount(ids[i], session)) {
          cursor = ids[i];
          break;
        }
      }
    }
    const { modifiedCount } = await EvidenceRebuild.updateOne(
      { _id: job._id, open: true, cursor: job.cursor },
      {
        $set: {
          cursor,
          status: done ? EVIDENCE_REBUILD_STATUS.COMPLETED : EVIDENCE_REBUILD_STATUS.RUNNING,
          startedAt: job.startedAt ?? now,
          ...(done && { completedAt: now }),
        },
        $inc: { marked, failed },
        ...(done && { $unset: { open: 1 } }),
      },
      { session },
    );
    return modifiedCount === 1;
  });
}

/**
 * Do one batch of the unfinished rebuild, if there is one. A crash before the
 * progress is saved repeats the batch, which is harmless: marking is idempotent.
 * One student failing is counted and skipped.
 *
 * @param {object} options
 * @param {() => Date} options.now
 * @param {number} [options.batch]
 * @param {() => boolean} [options.stopping] checked between students
 * @param {(err: Error) => void} [options.onFailure]
 * @param {typeof markStudentForRecalculation} [options.mark] for tests
 * @returns {Promise<null | { done: boolean, marked: number, failed: number }>} null:
 *   nothing to do, stopped part-way, or another worker saved this batch first
 */
export async function runRebuildBatch({
  now,
  batch = EVIDENCE_REBUILD_BATCH,
  stopping = () => false,
  onFailure,
  mark = markStudentForRecalculation,
}) {
  const job = await EvidenceRebuild.findOne({ open: true }).lean();
  if (!job) return null;
  const ids = await studentsAfter(job.cursor, batch);
  let marked = 0;
  let failed = 0;
  for (const id of ids) {
    if (stopping()) return null;
    try {
      if (await mark(id, { now: now() })) marked += 1;
    } catch (err) {
      failed += 1;
      onFailure?.(err);
    }
  }
  const done = ids.length < batch;
  const saved = await saveProgress(job, { ids, marked, failed, done, now: now() });
  return saved ? { done, marked, failed } : null;
}

/** Account deletion: an unfinished rebuild that stands at this account starts over. */
export function forgetRebuildCursor(userId, { session }) {
  return EvidenceRebuild.updateMany(
    { cursor: userId },
    { $set: { cursor: null, marked: 0, failed: 0 } },
    { session },
  );
}
