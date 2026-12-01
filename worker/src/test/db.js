import { randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import pino from 'pino';
import { inject } from 'vitest';
import {
  ChallengeTestCase,
  ChallengeValidation,
  ChallengeVersion,
  Evaluation,
  Submission,
} from '@proofwork/shared/models';
import { hashSource, initialProcessing, sourceByteLength } from '@proofwork/shared/submissions';

const MODELS = [Submission, Evaluation, ChallengeVersion, ChallengeTestCase, ChallengeValidation];

/** A database of its own on the shared in-memory replica set, with indexes. */
export async function connectTestDb() {
  await mongoose.connect(inject('mongoUri'), { dbName: `w_${randomUUID().slice(0, 8)}` });
  await Promise.all(MODELS.map((model) => model.syncIndexes()));
}

export async function disconnectTestDb() {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

export const clearSubmissions = () => Submission.collection.deleteMany({});

/** Through the driver: some models refuse deletes that tests need to make. */
export const clearAll = () => Promise.all(MODELS.map((m) => m.collection.deleteMany({})));

/**
 * A published version with its test records, as the API leaves it.
 *
 * @param {object} [options]
 * @param {{ visibility: string, input: string, expectedOutput: string }[]} [options.tests]
 */
export async function createVersion({
  tests = [
    { visibility: 'PUBLIC', input: '1 2\n', expectedOutput: '3\n' },
    { visibility: 'HIDDEN', input: '5 5\n', expectedOutput: '10\n' },
  ],
  limits = { timeLimitMs: 1000, memoryLimitMb: 256 },
  validatedAt = new Date('2026-05-01T00:00:00Z'),
  referenceSolution = null,
  ...over
} = {}) {
  const challengeId = over.challengeId ?? new mongoose.Types.ObjectId();
  const records = await ChallengeTestCase.create(tests.map((t) => ({ ...t, challengeId })));
  return ChallengeVersion.create({
    challengeId,
    number: 1,
    state: 'PUBLISHED',
    title: 'Sum',
    difficulty: 'EASY',
    limits,
    tests: records.map((r, i) => ({
      testCaseId: r._id,
      visibility: r.visibility,
      inputHash: `hash-${i}`,
      inputBytes: r.input.length,
      outputBytes: r.expectedOutput.length,
    })),
    referenceSolution,
    publishedAt: new Date('2026-05-01T00:00:00Z'),
    validatedAt,
    ...over,
  });
}

/** A queued submission for a version, as submitting leaves it. */
export const submissionFor = (version, over = {}) =>
  createSubmission({
    challengeId: version.challengeId,
    challengeSnapshot: {
      challengeVersionId: version._id,
      versionNumber: version.number,
      difficulty: version.difficulty,
      skillIds: [],
      limits: version.limits.toObject?.() ?? version.limits,
    },
    ...over,
  });

export const silentLogger = pino({ level: 'silent' });

/** A logger that keeps what it is told, for checking what never gets logged. */
export function recordingLogger() {
  const lines = [];
  const logger = pino({ level: 'trace' }, { write: (line) => lines.push(line) });
  return { logger, lines };
}

/** A clock tests can move forward. */
export function createTestClock(start = Date.now()) {
  let t = start;
  return {
    now: () => new Date(t),
    advance(ms) {
      t += ms;
    },
  };
}

const id = () => new mongoose.Types.ObjectId();

export const SOURCE_MARKER = 'zqWORKERSOURCEzq';

/** Store a queued submission, as the API does. */
export function createSubmission({
  now = new Date(),
  sourceCode = `// ${SOURCE_MARKER} ${randomBytes(4).toString('hex')}\nint main() {}\n`,
  ...overrides
} = {}) {
  return Submission.create({
    studentId: id(),
    challengeId: id(),
    challengeSlug: 'sum-of-two',
    challengeSnapshot: {
      challengeVersionId: id(),
      versionNumber: 1,
      difficulty: 'EASY',
      skillIds: [id()],
      limits: { timeLimitMs: 1000, memoryLimitMb: 256 },
    },
    language: 'cpp17',
    sourceCode,
    sourceHash: hashSource(sourceCode),
    sourceBytes: sourceByteLength(sourceCode),
    requestId: randomUUID(),
    ...initialProcessing(now),
    ...overrides,
  });
}

export const stored = (submissionId) => Submission.findById(submissionId).lean();
