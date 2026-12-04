import mongoose from 'mongoose';
import {
  CHALLENGE_LIMITS,
  DIFFICULTY,
  LANGUAGES,
  SUBMISSION_FAILURE,
  SUBMISSION_LIMITS,
  SUBMISSION_STATE,
  VERDICT,
} from '../constants/index.js';
import { sourceProblem } from '../submissions/source.js';

const { ObjectId } = mongoose.Schema.Types;

/** What the submission was sent for, copied from the published version. */
const snapshotSchema = new mongoose.Schema(
  {
    challengeVersionId: { type: ObjectId, ref: 'ChallengeVersion', required: true },
    versionNumber: { type: Number, required: true, min: 1 },
    difficulty: { type: String, required: true, enum: Object.values(DIFFICULTY) },
    skillIds: [{ type: ObjectId, ref: 'Skill' }],
    limits: {
      timeLimitMs: { type: Number, required: true },
      memoryLimitMb: { type: Number, required: true },
    },
  },
  { _id: false },
);

/** Held by the one worker currently allowed to change the submission. */
const leaseSchema = new mongoose.Schema(
  {
    token: { type: String, required: true },
    workerId: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { _id: false },
);

const failureSchema = new mongoose.Schema(
  {
    reason: { type: String, required: true, enum: Object.values(SUBMISSION_FAILURE) },
    at: { type: Date, required: true },
  },
  { _id: false },
);

/**
 * A piece of source code sent for a challenge (docs/database-design.md §2.12). What
 * was sent never changes; only the processing fields do, and only through the
 * conditional updates in `@proofwork/shared/submissions`. The document is also the
 * queue's outbox: `dispatch.nextAttemptAt` says when it should next be offered to the
 * queue (P7-3).
 */
const submissionSchema = new mongoose.Schema(
  {
    studentId: { type: ObjectId, ref: 'User', required: true },
    challengeId: { type: ObjectId, ref: 'Challenge', required: true },
    challengeSlug: { type: String, required: true, maxlength: CHALLENGE_LIMITS.SLUG_MAX },
    challengeSnapshot: { type: snapshotSchema, required: true },
    language: { type: String, required: true, enum: LANGUAGES },
    // A custom validator with a fixed message: Mongoose's built-in ones quote the value.
    sourceCode: {
      type: String,
      required: true,
      select: false,
      validate: { validator: (v) => sourceProblem(v) === null, message: 'Invalid source code' },
    },
    sourceHash: { type: String, required: true },
    sourceBytes: {
      type: Number,
      required: true,
      min: 1,
      max: SUBMISSION_LIMITS.SOURCE_BYTES_MAX,
    },
    // Chosen by the client; repeating a request can't create a second submission.
    requestId: { type: String, required: true, maxlength: 36 },
    // Set when this record retries an earlier one; `attempt` counts along that chain.
    retryOf: { type: ObjectId, ref: 'Submission', default: null },
    attempt: { type: Number, required: true, default: 1, min: 1 },
    createdAt: { type: Date, required: true },

    // ---- processing (the only fields that change) ----
    state: {
      type: String,
      required: true,
      enum: Object.values(SUBMISSION_STATE),
      default: SUBMISSION_STATE.QUEUED,
    },
    claims: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: SUBMISSION_LIMITS.CLAIMS_MAX,
    },
    faults: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: SUBMISSION_LIMITS.FAULTS_MAX,
    },
    lease: { type: leaseSchema, default: null },
    dispatch: {
      nextAttemptAt: { type: Date, default: null },
      deliveries: { type: Number, required: true, default: 0, min: 0 },
      lastDeliveredAt: { type: Date, default: null },
    },
    failure: { type: failureSchema, default: null },
    stateChangedAt: { type: Date, required: true },

    // The result: both set together, once, by the settle transition.
    verdict: { type: String, default: null, enum: [...Object.values(VERDICT), null] },
    evaluationId: { type: ObjectId, ref: 'Evaluation', default: null },
  },
  // Times come from the caller's clock, so behaviour that depends on them is testable.
  { timestamps: false },
);

// History: own submissions, newest first, optionally for one challenge.
submissionSchema.index({ studentId: 1, createdAt: -1, _id: -1 });
submissionSchema.index({ studentId: 1, challengeSlug: 1, createdAt: -1, _id: -1 });
// One submission per request, and at most one retry of a submission.
submissionSchema.index({ studentId: 1, requestId: 1 }, { unique: true });
submissionSchema.index(
  { retryOf: 1 },
  { unique: true, partialFilterExpression: { retryOf: { $type: 'objectId' } } },
);
// The sweeper: submissions due for delivery, and expired leases.
submissionSchema.index({ state: 1, 'dispatch.nextAttemptAt': 1 });
submissionSchema.index({ state: 1, 'lease.expiresAt': 1 });
// Walking the students who have graded work, in id order (evidence rebuild).
submissionSchema.index({ state: 1, studentId: 1 });
// The oldest one waiting, for the admin operations page.
submissionSchema.index({ state: 1, createdAt: 1 });

// ---------------------------------------------------------------------------
// Guards. They apply to everything done through this model; `bulkWrite`,
// `insertMany` and the raw driver skip them, and nothing here uses those.
// ---------------------------------------------------------------------------

const MUTABLE_FIELDS = new Set([
  'state',
  'claims',
  'faults',
  'lease',
  'dispatch',
  'failure',
  'stateChangedAt',
  'verdict',
  'evaluationId',
]);
const COUNTERS = new Set(['claims', 'faults']);
const RESULT_FIELDS = new Set(['verdict', 'evaluationId']);

const refuse = (reason) => {
  throw new Error(`Submission update refused: ${reason}`);
};

for (const hook of ['updateOne', 'updateMany', 'findOneAndUpdate']) {
  submissionSchema.pre(hook, function () {
    const update = this.getUpdate() ?? {};
    // A late or repeated job must never bring a deleted submission back.
    if (this.getOptions().upsert) refuse('submissions are never upserted');
    if (Array.isArray(update)) refuse('pipeline updates are not allowed');

    const changes = [];
    for (const [key, value] of Object.entries(update)) {
      if (!key.startsWith('$')) changes.push(['$set', key, value]);
      else if (key === '$set' || key === '$inc') {
        for (const [path, v] of Object.entries(value)) changes.push([key, path, v]);
      } else refuse(`${key} is not allowed`);
    }

    const filter = this.getFilter();
    const set = new Map(changes.filter(([op]) => op === '$set').map(([, path, v]) => [path, v]));
    // A result is written only by settling: from PROCESSING, by the lease holder,
    // to COMPLETED, with the verdict and its evaluation together.
    const settles =
      set.get('state') === SUBMISSION_STATE.COMPLETED &&
      filter.state === SUBMISSION_STATE.PROCESSING &&
      typeof filter['lease.token'] === 'string' &&
      Boolean(set.get('verdict')) &&
      Boolean(set.get('evaluationId'));

    for (const [operator, path, value] of changes) {
      const field = path.split('.')[0];
      if (!MUTABLE_FIELDS.has(field)) refuse(`${path} never changes`);
      // Claims and faults only ever go up, one at a time.
      if (COUNTERS.has(field) && !(operator === '$inc' && value === 1)) {
        refuse(`${field} can only be incremented by one`);
      }
      if (RESULT_FIELDS.has(field) && !settles) refuse(`${field} is written only by settling`);
      // Transitions are conditional: name the state you expect to move from.
      if (path === 'state') {
        if (typeof filter.state !== 'string') {
          refuse('a state change must filter by the current state');
        }
        if (value === SUBMISSION_STATE.COMPLETED && !settles) {
          refuse('only settling completes a submission');
        }
      }
    }
  });
}

for (const hook of ['replaceOne', 'findOneAndReplace']) {
  submissionSchema.pre(hook, () => refuse('submissions are never replaced'));
}

submissionSchema.pre('save', function () {
  if (!this.isNew) refuse('use the conditional transitions, not save()');
  if (this.state !== SUBMISSION_STATE.QUEUED || this.claims !== 0 || this.faults !== 0) {
    refuse('a new submission starts QUEUED and unclaimed');
  }
  if (this.lease || this.verdict || this.evaluationId) {
    refuse('a new submission has no lease and no result');
  }
});

export const Submission =
  mongoose.models.Submission || mongoose.model('Submission', submissionSchema);
