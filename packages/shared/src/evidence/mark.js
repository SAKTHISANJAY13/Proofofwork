/**
 * "This student's evidence must be recalculated", recorded in MongoDB. The mark is
 * the whole delivery mechanism: no queue, so nothing can be lost between a result
 * being stored and the evidence catching up.
 */
import { EvidenceState } from '../models/EvidenceState.js';
import { ACTIVE_RULES_VERSION } from './rules/index.js';

/**
 * Part of the transaction that stores a result. Creates the student's state the first
 * time. Two first marks at once end in a duplicate key: run the transaction again
 * (see `isFirstMarkRace`).
 */
export function markEvidenceDue(studentId, { now, session }) {
  return EvidenceState.updateOne(
    { studentId },
    {
      $inc: { revision: 1 },
      $set: { dueAt: now },
      $setOnInsert: { rulesVersion: ACTIVE_RULES_VERSION },
    },
    { upsert: true, session },
  );
}

/**
 * Mark for recalculation under the ACTIVE rules: the only way a student moves to a
 * new version. The caller audits it, and must hold the account (`lockUser`) in the
 * same transaction, so this can't recreate a state for a deleted account.
 */
export function requestRecalculation(studentId, { now, session }) {
  return EvidenceState.updateOne(
    { studentId },
    { $inc: { revision: 1 }, $set: { dueAt: now, rulesVersion: ACTIVE_RULES_VERSION } },
    { upsert: true, session },
  );
}

/** Mark every student who has evidence state, keeping each one's rules version. */
export function markAllEvidenceDue({ now, session } = {}) {
  return EvidenceState.updateMany({}, { $inc: { revision: 1 }, $set: { dueAt: now } }, { session });
}

export const isFirstMarkRace = (err) =>
  err?.code === 11000 && Object.keys(err.keyPattern ?? {}).join() === 'studentId';
