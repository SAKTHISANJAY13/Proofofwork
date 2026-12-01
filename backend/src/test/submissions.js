import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { Submission } from '@proofwork/shared/models';
import {
  claimSubmission,
  hashSource,
  initialProcessing,
  releaseSubmission,
  sourceByteLength,
} from '@proofwork/shared/submissions';
import { published } from './challenges.js';

const id = () => new mongoose.Types.ObjectId();

export const SOURCE = '#include <iostream>\nint main() {\n\tstd::cout << 42;\n}\n';

/** The fields of a new, valid submission, for tests that work below the API. */
export function submissionData({ now = new Date(), sourceCode = SOURCE, ...overrides } = {}) {
  return {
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
  };
}

export const createSubmission = (overrides) => Submission.create(submissionData(overrides));

/** The stored document, source included. */
export const stored = (submissionId) =>
  Submission.findById(submissionId).select('+sourceCode').lean();

// ---- Through the API ----

export const SUBMISSIONS = '/api/submissions';

/** A valid request body for the challenge the fixtures publish. */
export const submitBody = (over = {}) => ({
  challenge: 'sum-two-numbers',
  version: 1,
  language: 'cpp17',
  sourceCode: SOURCE,
  requestId: randomUUID(),
  ...over,
});

export const publishChallenge = (admin, skills, input) =>
  published(admin, skills, { slug: 'sum-two-numbers', ...input });

/** Submit and expect it to be accepted. */
export async function submit(student, over) {
  const res = await student.client.post(SUBMISSIONS, submitBody(over));
  if (res.status !== 202) throw new Error(`submit: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

/** Fail every evaluation, as a worker would until it gives up: INTERNAL_ERROR. */
export async function failSubmission(submissionId, now = new Date()) {
  let state;
  while (state !== 'INTERNAL_ERROR') {
    const taken = await claimSubmission(submissionId, { workerId: 'test', now });
    if (!taken) throw new Error('could not claim the submission');
    state = await releaseSubmission(submissionId, { token: taken.token, now, fault: true });
  }
}

/** A valid evaluation as the worker hands it to `settleSubmission`. */
export function evaluationData({ now = new Date(), ...overrides } = {}) {
  return {
    verdict: 'ACCEPTED',
    testsPassed: 1,
    testsTotal: 1,
    score: 100,
    tests: [{ testCaseId: id(), visibility: 'PUBLIC', verdict: 'ACCEPTED' }],
    engine: {
      evaluatorVersion: 1,
      comparison: 'v1',
      compiler: 'g++ (test)',
      imageId: 'sha256:test',
      runtime: 'runsc',
      workerId: 'test',
    },
    startedAt: now,
    finishedAt: now,
    ...overrides,
  };
}
