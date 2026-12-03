/** Fixtures for evidence tests: stored versions and graded submissions. */
import mongoose from 'mongoose';
import { Challenge, Skill } from '@proofwork/shared/models';
import { claimSubmission, settleSubmission } from '@proofwork/shared/submissions';
import { findDueEvidence, recalculateEvidence } from '@proofwork/shared/evidence';
import { createSubmission, evaluationData } from './submissions.js';

export const newId = () => new mongoose.Types.ObjectId();

export async function evidenceSkills() {
  const make = (slug, kind, extra = {}) =>
    Skill.create({ name: slug, slug, kind, category: 'Algorithms & Data Structures', ...extra });
  return {
    cpp: await make('cpp', 'LANGUAGE', { languageKey: 'cpp17' }),
    dsa: await make('dsa', 'UMBRELLA'),
    sorting: await make('sorting', 'TOPIC'),
    strings: await make('strings', 'TOPIC'),
    react: await make('react', 'CLAIM_ONLY'),
  };
}

/** A published version, written straight to the collection. */
export async function storedVersion({
  challengeId = newId(),
  difficulty = 'EASY',
  skillIds = [],
  validated = true,
  number = 1,
  title = 'A challenge',
  languages = ['cpp17'],
} = {}) {
  const _id = newId();
  await mongoose.connection.db.collection('challengeversions').insertOne({
    _id,
    challengeId,
    number,
    state: 'PUBLISHED',
    title,
    difficulty,
    skillIds,
    languages,
    tests: [],
    validatedAt: validated ? new Date() : null,
  });
  return { _id, challengeId, difficulty, skillIds, number };
}

/** A queued submission against a stored version. */
export function queuedFor(studentId, version, overrides = {}) {
  return createSubmission({
    studentId,
    challengeId: version.challengeId,
    challengeSnapshot: {
      challengeVersionId: version._id,
      versionNumber: version.number,
      difficulty: version.difficulty,
      skillIds: version.skillIds,
      limits: { timeLimitMs: 1000, memoryLimitMb: 256 },
    },
    ...overrides,
  });
}

/** Claim and settle, as the execution worker does. */
export async function settle(submission, verdict = 'ACCEPTED', now = new Date()) {
  const { token } = await claimSubmission(submission._id, { workerId: 'test', now });
  const evaluationId = await settleSubmission(submission._id, {
    token,
    now,
    evaluation: evaluationData({ now, verdict, score: verdict === 'ACCEPTED' ? 100 : 0 }),
  });
  return { token, evaluationId };
}

export async function graded(studentId, version, { verdict, now, ...overrides } = {}) {
  const submission = await queuedFor(studentId, version, { ...(now && { now }), ...overrides });
  await settle(submission, verdict, now);
  return submission;
}

/** Everything due, once, as the worker's loop does. */
export async function runEvidence(now = new Date(Date.now() + 60_000)) {
  const due = await findDueEvidence({ now, limit: 1000 });
  for (const { _id } of due) await recalculateEvidence(_id, { now });
  return due.length;
}

let published = 0;
/** A challenge whose current version is stored, so it can count towards availability. */
export async function storedChallenge({ status = 'PUBLISHED', ...options } = {}) {
  const version = await storedVersion(options);
  published += 1;
  await Challenge.collection.insertOne({
    _id: version.challengeId,
    slug: `stored-${published}`,
    status,
    currentVersionId: version._id,
  });
  return { ...version, slug: `stored-${published}` };
}
