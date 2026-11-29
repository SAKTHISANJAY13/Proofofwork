import { randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import pino from 'pino';
import { inject } from 'vitest';
import { Submission } from '@proofwork/shared/models';
import { hashSource, initialProcessing, sourceByteLength } from '@proofwork/shared/submissions';

/** A database of its own on the shared in-memory replica set, with indexes. */
export async function connectTestDb() {
  await mongoose.connect(inject('mongoUri'), { dbName: `w_${randomUUID().slice(0, 8)}` });
  await Submission.syncIndexes();
}

export async function disconnectTestDb() {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

export const clearSubmissions = () => Submission.collection.deleteMany({});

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
export function createSubmission({ now = new Date(), ...overrides } = {}) {
  const sourceCode = `// ${SOURCE_MARKER} ${randomBytes(4).toString('hex')}\nint main() {}\n`;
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
