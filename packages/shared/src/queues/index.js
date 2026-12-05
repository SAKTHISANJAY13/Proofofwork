import { z } from 'zod';
import { CAPABILITY_STATE, SANDBOX_STATE } from '../constants/index.js';

/** Queue names. One definition so producer (API) and consumer (worker) can't drift. */
export const QUEUES = Object.freeze({
  EMAIL: 'email',
  EVALUATION: 'evaluation',
  VALIDATION: 'validation',
});

export const EMAIL_TEMPLATES = Object.freeze({
  VERIFY_EMAIL: 'VERIFY_EMAIL',
  ACCOUNT_EXISTS: 'ACCOUNT_EXISTS',
  RESET_PASSWORD: 'RESET_PASSWORD',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  ORG_APPROVED: 'ORG_APPROVED',
  ORG_REJECTED: 'ORG_REJECTED',
  ORG_INVITE: 'ORG_INVITE',
});

const objectId = z.string().regex(/^[a-f0-9]{24}$/);
const sealedToken = z.string().min(1);

/**
 * Email job payload: one strict shape per kind of email, so a field that doesn't
 * belong (an address, a plaintext token) is rejected. No payload carries an email
 * address or a plaintext token: the worker looks the address up by id, and token
 * links carry only an AES-GCM sealed token (decision E).
 */
export const emailJobSchema = z.discriminatedUnion('template', [
  z.strictObject({
    template: z.enum([EMAIL_TEMPLATES.VERIFY_EMAIL, EMAIL_TEMPLATES.RESET_PASSWORD]),
    userId: objectId,
    sealedToken,
  }),
  z.strictObject({
    template: z.enum([EMAIL_TEMPLATES.ACCOUNT_EXISTS, EMAIL_TEMPLATES.PASSWORD_CHANGED]),
    userId: objectId,
  }),
  z.strictObject({
    template: z.enum([EMAIL_TEMPLATES.ORG_APPROVED, EMAIL_TEMPLATES.ORG_REJECTED]),
    userId: objectId,
    orgId: objectId,
  }),
  // The recipient may have no account yet, so the job names the invitation instead.
  z.strictObject({
    template: z.literal(EMAIL_TEMPLATES.ORG_INVITE),
    inviteId: objectId,
    sealedToken,
  }),
]);

/** BullMQ job options for email: retry, and never keep job data after it finishes. */
export const EMAIL_JOB_OPTIONS = Object.freeze({
  // Waits of 30 s, 1, 2 and 4 minutes: rides out a short provider outage while a
  // 30-minute reset link is still good. The worker checks the token on every attempt.
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: true,
  removeOnFail: true,
});

export const EVALUATION_JOB_NAME = 'evaluate';

/**
 * Evaluation job payload: only which submission to look at. Source code, test data,
 * names and secrets never go into Redis; the worker reads MongoDB, which is the
 * source of truth (P7-3).
 */
export const evaluationJobSchema = z.strictObject({ submissionId: objectId });

/**
 * One job per submission. BullMQ rejects ":" in custom ids, and ignores `add` for an
 * id it already holds, so finished jobs are never kept. BullMQ doesn't retry either:
 * MongoDB counts claims (P7-4).
 */
export const evaluationJobId = (submissionId) => `submission-${submissionId}`;

export const EVALUATION_JOB_OPTIONS = Object.freeze({
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: true,
});

/**
 * A producer queue that survives a failed set-up.
 *
 * BullMQ prepares a Queue once (waits for Redis, then asks its version) and keeps the
 * outcome for the life of the instance. If the connection drops during that step, every
 * later call on that instance fails, even after Redis is back. Such an instance is
 * dropped here, so the next `get()` makes a new one. The connection belongs to the
 * caller and stays open.
 *
 * @param {() => import('bullmq').Queue} create
 */
export function createRecoveringQueue(create) {
  let queue = null;

  function open() {
    const created = create();
    // Stays pending while Redis is unreachable; rejects only if set-up failed.
    created.waitUntilReady().catch(async () => {
      if (queue === created) queue = null;
      await created.close().catch(() => {});
    });
    return created;
  }

  return {
    get: () => (queue ??= open()),
    async close() {
      const current = queue;
      queue = null;
      await current?.close();
    },
  };
}

/** Job states in which BullMQ would ignore `add` although nothing will run the job. */
const DEAD_JOB_STATES = new Set(['completed', 'failed', 'unknown']);

/**
 * Make sure the queue holds one live job for a submission; used by the API after
 * storing it and by the worker's sweeper. Safe to repeat and to run concurrently: a
 * second `add` of an id that exists does nothing. A job that exists but will never
 * run again is removed first, or it would block redelivery for good.
 *
 * Throws if Redis can't be reached. Nothing here counts as a claim or a failure of
 * the submission (P7-4).
 *
 * @param {import('bullmq').Queue} queue
 * @returns {Promise<'added' | 'present'>}
 */
export async function ensureEvaluationJob(queue, submissionId) {
  const data = evaluationJobSchema.parse({ submissionId });
  const jobId = evaluationJobId(submissionId);
  return ensureJob(queue, EVALUATION_JOB_NAME, data, { ...EVALUATION_JOB_OPTIONS, jobId });
}

/** Add a job under its fixed id, replacing a copy that will never run. */
async function ensureJob(queue, name, data, options) {
  const existing = await queue.getJob(options.jobId);
  if (existing) {
    if (!DEAD_JOB_STATES.has(await existing.getState())) return 'present';
    await existing.remove();
  }
  await queue.add(name, data, options);
  return 'added';
}

// ---------------------------------------------------------------------------
// Validation of a published challenge version (P8-6)
// ---------------------------------------------------------------------------

export const VALIDATION_JOB_NAME = 'validate';

/** Only which version to check. The worker reads everything else from MongoDB. */
export const validationJobSchema = z.strictObject({ challengeVersionId: objectId });

export const validationJobId = (challengeVersionId) => `version-${challengeVersionId}`;

/** Queue a check of one version; one waiting job per version. */
export async function ensureValidationJob(queue, challengeVersionId) {
  const data = validationJobSchema.parse({ challengeVersionId });
  const jobId = validationJobId(challengeVersionId);
  return ensureJob(queue, VALIDATION_JOB_NAME, data, { ...EVALUATION_JOB_OPTIONS, jobId });
}

/**
 * Give a queue operation a ceiling: rejects if the queue doesn't answer in time. An
 * attempt that outlives it may still succeed, which is harmless.
 */
async function answeredWithin(timeoutMs, operation) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('The queue did not answer in time')), timeoutMs);
  });
  try {
    return await Promise.race([operation(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** `ensureEvaluationJob` with a ceiling. */
export const deliverEvaluationJob = (queue, submissionId, { timeoutMs }) =>
  answeredWithin(timeoutMs, () => ensureEvaluationJob(queue, submissionId));

/** `ensureValidationJob` with a ceiling. */
export const deliverValidationJob = (queue, challengeVersionId, { timeoutMs }) =>
  answeredWithin(timeoutMs, () => ensureValidationJob(queue, challengeVersionId));

// ---------------------------------------------------------------------------
// Worker heartbeat (Phase 13)
// ---------------------------------------------------------------------------

const time = z.iso.datetime().nullable();
const capability = z.enum(Object.values(CAPABILITY_STATE));

/** Everything a heartbeat may say: no host, process, socket, image or environment. */
export const heartbeatSchema = z.strictObject({
  roles: z.array(z.enum(['execution', 'jobs'])),
  startedAt: z.iso.datetime(),
  at: z.iso.datetime(),
  /** null: this worker has no execution role. */
  sandbox: z.enum(Object.values(SANDBOX_STATE)).nullable(),
  /** When each loop of the jobs role last finished a turn without failing. */
  loops: z.strictObject({ recovery: time, evidence: time }),
  /** Only what this worker's roles do. Optional: older workers don't send it. */
  capabilities: z
    .strictObject({
      email: capability,
      recovery: capability,
      evidence: capability,
      evaluation: capability,
    })
    .partial()
    .optional(),
});
