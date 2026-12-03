/**
 * Replace a student's evidence with what their stored results say, in one
 * transaction. It is a full recalculation, never an increment (ADR-4), so running it
 * again, twice at once or after a crash gives the same rows.
 */
import mongoose from 'mongoose';
import { EVIDENCE_TIMING, SUBMISSION_STATE } from '../constants/index.js';
import { ChallengeVersion } from '../models/ChallengeVersion.js';
import { Evaluation } from '../models/Evaluation.js';
import { EvidenceState } from '../models/EvidenceState.js';
import { Skill } from '../models/Skill.js';
import { SkillEvidence } from '../models/SkillEvidence.js';
import { Submission } from '../models/Submission.js';
import { computeSkillEvidence, eligibleAssessments } from './compute.js';
import { rulesFor } from './rules/index.js';

/**
 * Everything the engine needs about one student. No source code, test data or
 * reference solution is selected. One query at a time: a transaction's session can't
 * run them in parallel.
 */
async function loadInputs(studentId, session) {
  const submissions = await Submission.find(
    { studentId, state: SUBMISSION_STATE.COMPLETED },
    {
      studentId: 1,
      challengeId: 1,
      challengeSnapshot: 1,
      language: 1,
      state: 1,
      evaluationId: 1,
      createdAt: 1,
    },
  )
    .session(session)
    .lean();
  const evaluations = await Evaluation.find(
    { _id: { $in: submissions.map((s) => s.evaluationId) } },
    {
      submissionId: 1,
      studentId: 1,
      challengeId: 1,
      challengeVersionId: 1,
      verdict: 1,
      score: 1,
      finishedAt: 1,
    },
  )
    .session(session)
    .lean();
  const validatedVersionIds = await ChallengeVersion.find({
    _id: { $in: submissions.map((s) => s.challengeSnapshot.challengeVersionId) },
    validatedAt: { $ne: null },
  })
    .distinct('_id')
    .session(session);
  const skills = await Skill.find({}, { kind: 1, languageKey: 1, retiredAt: 1 })
    .session(session)
    .lean();
  return { submissions, evaluations, validatedVersionIds, skills };
}

async function replaceRows(studentId, rows, { now, session }) {
  for (const row of rows) {
    await SkillEvidence.replaceOne(
      { studentId, skillId: row.skillId },
      { ...row, studentId, computedAt: now },
      { upsert: true, session, runValidators: true },
    );
  }
  await SkillEvidence.deleteMany(
    { studentId, skillId: { $nin: rows.map((r) => r.skillId) } },
    { session },
  );
}

/**
 * Recalculate one due student. Taking the state document is the transaction's first
 * write, so a new result, an account deletion or a second worker conflicts with this
 * and one of the two runs again. Nothing here can create a state, so a deleted
 * account gets nothing back.
 *
 * @param {unknown} stateId
 * @param {{ now: Date }} options
 * @returns {Promise<boolean>} false: gone, or not due any more
 */
export async function recalculateEvidence(stateId, { now }) {
  const session = await mongoose.startSession();
  try {
    let done = false;
    // The driver may run this again after a conflict; it keeps nothing between runs.
    await session.withTransaction(async () => {
      done = false;
      const state = await EvidenceState.findOneAndUpdate(
        { _id: stateId, dueAt: { $ne: null, $lte: now } },
        { $set: { dueAt: null, calculatedAt: now, failures: 0, lastError: null } },
        { session, returnDocument: 'after' },
      ).lean();
      if (!state) return;
      const { skills, ...inputs } = await loadInputs(state.studentId, session);
      const rows = computeSkillEvidence({
        assessments: eligibleAssessments(inputs),
        skills,
        rules: rulesFor(state.rulesVersion),
      });
      await replaceRows(state.studentId, rows, { now, session });
      await EvidenceState.updateOne(
        { _id: stateId },
        { $set: { appliedRevision: state.revision } },
        { session },
      );
      done = true;
    });
    return done;
  } finally {
    await session.endSession();
  }
}

/** Students due now, longest waiting first. */
export function findDueEvidence({ now, limit = EVIDENCE_TIMING.BATCH }) {
  return EvidenceState.find({ dueAt: { $ne: null, $lte: now } }, { _id: 1 })
    .sort({ dueAt: 1 })
    .limit(limit)
    .lean();
}

/**
 * A recalculation failed: try again later, longer each time. Ignored if a newer
 * result has marked the student since. Only the error's name and code are kept.
 */
export async function recordRecalculationFailure(stateId, err, { now }) {
  const state = await EvidenceState.findById(stateId, { revision: 1, failures: 1 }).lean();
  if (!state) return;
  const wait = Math.min(
    EVIDENCE_TIMING.RETRY_MS * 2 ** state.failures,
    EVIDENCE_TIMING.RETRY_MAX_MS,
  );
  await EvidenceState.updateOne(
    { _id: stateId, revision: state.revision, dueAt: { $ne: null } },
    {
      $inc: { failures: 1 },
      $set: {
        dueAt: new Date(now.getTime() + wait),
        lastError: {
          name: String(err?.name ?? 'Error').slice(0, 100),
          code: err?.code === undefined ? null : String(err.code).slice(0, 100),
          at: now,
        },
      },
    },
  );
}
