/**
 * Every change to a submission's processing fields, used by the API and the worker
 * (docs/submission-lifecycle.md). Each is one conditional update: it names what it
 * expects to find, so a late, repeated or concurrent caller changes nothing. All
 * take the current time from the caller.
 *
 *   QUEUED     → PROCESSING      claim (at most CLAIMS_MAX times)
 *   PROCESSING → QUEUED          release, or the lease expired
 *   PROCESSING → INTERNAL_ERROR  the same, with no claim left
 */
import { randomUUID } from 'node:crypto';
import {
  SUBMISSION_FAILURE,
  SUBMISSION_LIMITS,
  SUBMISSION_STATE,
  SUBMISSION_TIMING,
} from '../constants/index.js';
import { Submission } from '../models/Submission.js';

export { hashSource, sourceByteLength, sourceProblem } from './source.js';

const { QUEUED, PROCESSING, INTERNAL_ERROR } = SUBMISSION_STATE;

const later = (now, ms) => new Date(now.getTime() + ms);

/** The processing fields a new submission starts with: waiting, and due at once. */
export const initialProcessing = (now) => ({
  createdAt: now,
  stateChangedAt: now,
  state: QUEUED,
  claims: 0,
  dispatch: { nextAttemptAt: now, deliveries: 0, lastDeliveredAt: null },
});

// ---------------------------------------------------------------------------
// Leases
// ---------------------------------------------------------------------------

/**
 * Take a queued submission. Uses up one claim, whatever happens next.
 * @returns {Promise<null | { submission: object, token: string }>} null if it isn't
 *   there to take: gone, held by someone, finished, or out of claims
 */
export async function claimSubmission(
  submissionId,
  { workerId, now, leaseMs = SUBMISSION_TIMING.LEASE_MS },
) {
  const token = randomUUID();
  const submission = await Submission.findOneAndUpdate(
    { _id: submissionId, state: QUEUED, claims: { $lt: SUBMISSION_LIMITS.CLAIMS_MAX } },
    {
      $set: {
        state: PROCESSING,
        stateChangedAt: now,
        lease: { token, workerId, expiresAt: later(now, leaseMs) },
      },
      $inc: { claims: 1 },
    },
    { returnDocument: 'after' },
  ).lean();
  return submission ? { submission, token } : null;
}

/**
 * Keep a lease alive. Only its holder can, and only before it has expired.
 * @returns {Promise<boolean>} false means the lease is lost: stop working
 */
export async function renewLease(
  submissionId,
  { token, now, leaseMs = SUBMISSION_TIMING.LEASE_MS },
) {
  const { matchedCount } = await Submission.updateOne(
    { _id: submissionId, state: PROCESSING, 'lease.token': token, 'lease.expiresAt': { $gt: now } },
    { $set: { 'lease.expiresAt': later(now, leaseMs) } },
  );
  return matchedCount === 1;
}

/** End a claim without a result: back to the queue, or give up if it was the last. */
async function endClaim({ _id, claims }, { token, now, match = {} }) {
  const exhausted = claims >= SUBMISSION_LIMITS.CLAIMS_MAX;
  const state = exhausted ? INTERNAL_ERROR : QUEUED;
  const wait = SUBMISSION_TIMING.RELEASE_BACKOFF_MS * 2 ** (claims - 1);
  const { matchedCount } = await Submission.updateOne(
    { ...match, _id, state: PROCESSING, 'lease.token': token },
    {
      $set: {
        state,
        stateChangedAt: now,
        lease: null,
        failure: exhausted ? { reason: SUBMISSION_FAILURE.CLAIMS_EXHAUSTED, at: now } : null,
        'dispatch.nextAttemptAt': exhausted ? null : later(now, wait),
        'dispatch.deliveries': 0,
      },
    },
  );
  return matchedCount === 1 ? state : null;
}

/**
 * Give a submission up (infrastructure failure, or the worker is stopping). Never a
 * judgement on the code.
 * @returns {Promise<null | 'QUEUED' | 'INTERNAL_ERROR'>} null if the lease isn't held
 */
export async function releaseSubmission(submissionId, { token, now }) {
  const held = await Submission.findOne(
    { _id: submissionId, state: PROCESSING, 'lease.token': token },
    { claims: 1 },
  ).lean();
  return held ? endClaim(held, { token, now }) : null;
}

/** Take back leases whose holders stopped renewing them. Safe to run concurrently. */
export async function releaseExpiredLeases({ now, limit = 100 }) {
  const expired = await Submission.find(
    { state: PROCESSING, 'lease.expiresAt': { $lte: now } },
    { claims: 1, 'lease.token': 1 },
  )
    .sort({ 'lease.expiresAt': 1 })
    .limit(limit)
    .lean();

  const released = { requeued: [], failed: [] };
  for (const held of expired) {
    const state = await endClaim(held, {
      token: held.lease.token,
      now,
      match: { 'lease.expiresAt': { $lte: now } }, // not if it was renewed meanwhile
    });
    if (state === QUEUED) released.requeued.push(String(held._id));
    if (state === INTERNAL_ERROR) released.failed.push(String(held._id));
  }
  return released;
}

// ---------------------------------------------------------------------------
// Delivery to the queue. None of this uses up a claim.
// ---------------------------------------------------------------------------

/** Queued submissions that should be offered to the queue now, longest waiting first. */
export function findDueSubmissions({ now, limit = 100 }) {
  return Submission.find(
    { state: QUEUED, 'dispatch.nextAttemptAt': { $lte: now } },
    { claims: 1, dispatch: 1 },
  )
    .sort({ 'dispatch.nextAttemptAt': 1 })
    .limit(limit)
    .lean();
}

/**
 * Take a due submission off the due list while delivering it, so that of several
 * sweepers only one delivers it. If that one dies, it simply becomes due again.
 */
export async function holdForDelivery(due, { now }) {
  const { matchedCount } = await Submission.updateOne(
    {
      _id: due._id,
      state: QUEUED,
      claims: due.claims,
      'dispatch.nextAttemptAt': due.dispatch.nextAttemptAt,
    },
    { $set: { 'dispatch.nextAttemptAt': later(now, SUBMISSION_TIMING.REDELIVERY_MS) } },
  );
  return matchedCount === 1;
}

/**
 * The queue holds a job for it. Check again later, less often each time, because jobs
 * can be lost. Ignored if a worker has claimed it since.
 */
export async function recordDelivery({ _id, claims, dispatch }, { now }) {
  const wait = Math.min(
    SUBMISSION_TIMING.REDELIVERY_MS * 2 ** dispatch.deliveries,
    SUBMISSION_TIMING.REDELIVERY_MAX_MS,
  );
  await Submission.updateOne(
    { _id, state: QUEUED, claims },
    {
      $set: { 'dispatch.nextAttemptAt': later(now, wait), 'dispatch.lastDeliveredAt': now },
      $inc: { 'dispatch.deliveries': 1 },
    },
  );
}

/** The queue couldn't take it: try again soon. */
export async function recordDeliveryFailure({ _id, claims }, { now }) {
  await Submission.updateOne(
    { _id, state: QUEUED, claims },
    {
      $set: { 'dispatch.nextAttemptAt': later(now, SUBMISSION_TIMING.DELIVERY_RETRY_MS) },
    },
  );
}
