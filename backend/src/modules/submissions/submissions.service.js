import { randomUUID } from 'node:crypto';
import { Submission } from '@proofwork/shared/models';
import { SUBMISSION_STATE } from '@proofwork/shared/constants';
import {
  hashSource,
  initialProcessing,
  recordDelivery,
  recordDeliveryFailure,
  sourceByteLength,
} from '@proofwork/shared/submissions';
import { AppError } from '../../lib/AppError.js';
import { decodeCursor, encodeCursor } from '../../lib/cursor.js';
import { withTransaction } from '../../lib/transaction.js';
import { guardActiveUser } from '../../lib/userGuard.js';
import {
  describePinnedVersions,
  findSubmittableVersion,
  pinnedChallengePage,
} from '../challenges/submissionAccess.js';
import {
  toSubmissionDetail,
  toSubmissionStatus,
  toSubmissionSummary,
} from './submissions.serializers.js';
import { resultsOf } from './submissionResults.js';

const CURSOR_SCOPE = 'submissions';

/** Someone else's submission answers exactly like one that doesn't exist. */
const notFound = () => new AppError('NOT_FOUND', 404, 'Submission not found');

/**
 * A database error can carry the documents being written, source code included, and
 * unexpected errors are logged whole. Only the kind of error goes further. Wraps the
 * transaction from outside, so the driver still sees the errors it retries.
 */
async function withoutSource(work) {
  try {
    return await work();
  } catch (err) {
    if (err instanceof AppError) throw err;
    const kind = [err?.name ?? 'Error', err?.code].filter(Boolean).join(' ');
    // eslint-disable-next-line preserve-caught-error -- the cause holds the values
    throw new Error(`Submission could not be stored (${kind})`);
  }
}

/** A repeated request id must mean the same request. */
function assertSameRequest(existing, input, sourceHash) {
  const same =
    existing.challengeSlug === input.challenge &&
    existing.challengeSnapshot.versionNumber === input.version &&
    existing.language === input.language &&
    existing.sourceHash === sourceHash;
  if (!same) {
    throw new AppError(
      'CONFLICT',
      409,
      'This request id was already used for a different submission.',
    );
  }
}

export function createSubmissionsService({ env, logger, clock, submissionQueue }) {
  /** The id of each submission's retry, for those that have one. */
  async function retriesOf(submissions) {
    const retries = await Submission.find({ retryOf: { $in: submissions.map((s) => s._id) } })
      .select('retryOf')
      .lean();
    const bySource = new Map(retries.map((r) => [String(r.retryOf), r._id]));
    return (submission) => bySource.get(String(submission._id)) ?? null;
  }

  async function views(submissions, serialize) {
    const [describe, retryId, result] = await Promise.all([
      describePinnedVersions(
        submissions.map((s) => ({
          challengeId: s.challengeId,
          challengeVersionId: s.challengeSnapshot.challengeVersionId,
        })),
      ),
      retriesOf(submissions),
      resultsOf(submissions, { detail: serialize === toSubmissionDetail }),
    ]);
    return submissions.map((s) =>
      serialize(s, {
        challenge: describe({
          challengeId: s.challengeId,
          challengeVersionId: s.challengeSnapshot.challengeVersionId,
        }),
        retryId: retryId(s),
        result: result(s),
      }),
    );
  }

  const view = async (submission, serialize = toSubmissionSummary) =>
    (await views([submission], serialize))[0];

  /** The caller's own submission, or the same 404 as for one that doesn't exist. */
  async function own(studentId, submissionId, { source = false } = {}) {
    const query = Submission.findOne({ _id: submissionId, studentId });
    if (source) query.select('+sourceCode');
    const submission = await query.lean();
    if (!submission) throw notFound();
    return submission;
  }

  /**
   * Offer a just-stored submission to the queue. It never fails the request: the
   * submission is safe, and the sweeper delivers whatever isn't delivered here.
   */
  async function deliver(submission) {
    const submissionId = String(submission._id);
    try {
      let delivered = true;
      try {
        await submissionQueue.deliver(submissionId);
      } catch (err) {
        delivered = false;
        logger.warn(
          { submissionId, err: err.message },
          'Submission not queued yet; the sweeper will deliver it',
        );
      }
      const record = delivered ? recordDelivery : recordDeliveryFailure;
      await record(submission, { now: clock.now() });
    } catch (err) {
      logger.warn({ submissionId, err: err.name }, 'Delivery could not be recorded');
    }
  }

  /** Store the result of `write` in a transaction, then deliver it if it is new. */
  async function accept(studentId, write) {
    const { submission, created } = await withoutSource(() =>
      withTransaction(async (session) => {
        // First: orders this against account deletion, and one student's requests.
        await guardActiveUser(studentId, session);
        return write(session);
      }),
    );
    if (created) await deliver(submission);
    return view(submission);
  }

  async function insert(fields, session) {
    const [created] = await Submission.create([{ ...fields, ...initialProcessing(clock.now()) }], {
      session,
    });
    return { submission: created.toObject(), created: true };
  }

  return {
    /**
     * Store a submission, pinned to the version the student read, and offer it to the
     * queue. Nothing is compiled, run or judged here: that is the worker's sandbox.
     */
    create(studentId, input) {
      const sourceHash = hashSource(input.sourceCode);
      return accept(studentId, async (session) => {
        // Checked before eligibility: a resent request gets its answer even if the
        // challenge has changed since.
        const existing = await Submission.findOne({ studentId, requestId: input.requestId })
          .session(session)
          .lean();
        if (existing) {
          assertSameRequest(existing, input, sourceHash);
          return { submission: existing, created: false };
        }
        const { challenge, version } = await findSubmittableVersion(
          input.challenge,
          input.version,
          session,
        );
        if (!version.languages.includes(input.language)) {
          throw new AppError('VALIDATION_ERROR', 400, 'Request validation failed', [
            { path: 'language', message: 'This challenge doesn’t accept that language.' },
          ]);
        }
        return insert(
          {
            studentId,
            challengeId: challenge._id,
            challengeSlug: challenge.slug,
            challengeSnapshot: {
              challengeVersionId: version._id,
              versionNumber: version.number,
              difficulty: version.difficulty,
              skillIds: version.skillIds,
              limits: version.limits,
            },
            language: input.language,
            sourceCode: input.sourceCode,
            sourceHash,
            sourceBytes: sourceByteLength(input.sourceCode),
            requestId: input.requestId,
          },
          session,
        );
      });
    },

    /**
     * A new submission with the same code and version as one the platform failed to
     * process (P7-11). The original is left as it is. Allowed after the challenge was
     * archived or republished: the work was validly submitted.
     */
    retry(studentId, submissionId) {
      return accept(studentId, async (session) => {
        const original = await Submission.findOne({ _id: submissionId, studentId })
          .select('+sourceCode')
          .session(session)
          .lean();
        if (!original) throw notFound();
        if (original.state !== SUBMISSION_STATE.INTERNAL_ERROR) {
          throw new AppError(
            'CONFLICT',
            409,
            'Only a submission that failed on our side can be retried.',
          );
        }
        const existing = await Submission.findOne({ retryOf: original._id })
          .session(session)
          .lean();
        if (existing) return { submission: existing, created: false };
        return insert(
          {
            studentId,
            challengeId: original.challengeId,
            challengeSlug: original.challengeSlug,
            challengeSnapshot: original.challengeSnapshot,
            language: original.language,
            sourceCode: original.sourceCode,
            sourceHash: original.sourceHash,
            sourceBytes: original.sourceBytes,
            requestId: randomUUID(),
            retryOf: original._id,
            attempt: original.attempt + 1,
          },
          session,
        );
      });
    },

    /** The caller's submissions, newest first, optionally for one challenge. */
    async history(studentId, { challenge, cursor, limit }) {
      const filter = { studentId };
      if (challenge) filter.challengeSlug = challenge;
      if (cursor) {
        const { sortValue, id } = decodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, cursor);
        const before = new Date(sortValue);
        filter.$or = [{ createdAt: { $lt: before } }, { createdAt: before, _id: { $lt: id } }];
      }
      const rows = await Submission.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1) // one extra row says whether another page exists
        .lean();
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: await views(page, toSubmissionSummary),
        meta: {
          limit,
          nextCursor:
            rows.length > limit
              ? encodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, {
                  sortValue: last.createdAt,
                  id: last._id,
                })
              : null,
        },
      };
    },

    async detail(studentId, submissionId) {
      return view(await own(studentId, submissionId, { source: true }), toSubmissionDetail);
    },

    async status(studentId, submissionId) {
      const submission = await own(studentId, submissionId);
      const [retryId, result] = await Promise.all([
        retriesOf([submission]),
        resultsOf([submission]),
      ]);
      return toSubmissionStatus(submission, {
        retryId: retryId(submission),
        result: result(submission),
      });
    },

    /** The public part of the version this submission was sent for (P7-10). */
    async challengeVersion(studentId, submissionId) {
      const submission = await own(studentId, submissionId);
      return pinnedChallengePage({
        challengeId: submission.challengeId,
        challengeVersionId: submission.challengeSnapshot.challengeVersionId,
      });
    },
  };
}
