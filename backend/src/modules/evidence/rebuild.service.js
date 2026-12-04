import { AuditLog, EvidenceRebuild, EvidenceState, Submission } from '@proofwork/shared/models';
import { AUDIT_ACTIONS, AUDIT_TARGET_TYPES, SUBMISSION_STATE } from '@proofwork/shared/constants';
import {
  ACTIVE_RULES_VERSION,
  countStudentsWithResults,
  markStudentForRecalculation,
} from '@proofwork/shared/evidence';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import { withTransaction } from '../../lib/transaction.js';
import { toRebuildView } from './rebuildView.js';

/**
 * Asking for evidence to be recalculated: after new rules, to backfill results stored
 * before evidence existed, or to repair. It only marks students as due; the worker
 * calculates. Safe to repeat. Nothing here can set a status.
 */
export function createEvidenceRebuild({ clock = systemClock } = {}) {
  const audit = (actor, { studentId, marked }, session) =>
    AuditLog.create(
      [
        {
          action: AUDIT_ACTIONS.EVIDENCE_RECALCULATION_REQUESTED,
          role: actor.role,
          ...(actor.id && { actorId: actor.id }),
          ...(studentId && { targetType: AUDIT_TARGET_TYPES.STUDENT, targetId: studentId }),
          details: {
            scope: studentId ? 'STUDENT' : 'ALL',
            ...(marked !== undefined && { marked }),
            rulesVersion: ACTIVE_RULES_VERSION,
          },
          at: clock.now(),
        },
      ],
      { session },
    );

  /** Everyone with a graded submission or evidence state. */
  async function everyStudent() {
    const [graded, known] = await Promise.all([
      Submission.distinct('studentId', { state: SUBMISSION_STATE.COMPLETED }),
      EvidenceState.distinct('studentId'),
    ]);
    return [...new Map([...graded, ...known].map((id) => [String(id), id])).values()];
  }

  const hasResults = async (studentId) =>
    Boolean(
      (await Submission.exists({ studentId, state: SUBMISSION_STATE.COMPLETED })) ||
      (await EvidenceState.exists({ studentId })),
    );

  /** One student, now: null if they have no results, or no account. */
  async function one(actor, studentId) {
    if (!(await hasResults(studentId))) return null;
    const record = (session) => audit(actor, { studentId, marked: 1 }, session);
    const marked = await markStudentForRecalculation(studentId, { now: clock.now(), record });
    return marked ? { marked: 1 } : null;
  }

  const alreadyRunning = () =>
    new AppError('CONFLICT', 409, 'A recalculation of everyone is already under way.');

  return {
    /**
     * An administrator's request for everyone: stored with its audit entry, and done
     * by the worker in batches. Only one may be unfinished.
     */
    async requestAll(actor) {
      const total = await countStudentsWithResults();
      try {
        const job = await withTransaction(async (session) => {
          const [created] = await EvidenceRebuild.create(
            [{ open: true, total, requestedAt: clock.now() }],
            { session },
          );
          await audit(actor, {}, session);
          return created;
        });
        return toRebuildView(job);
      } catch (err) {
        if (err?.code === 11000) throw alreadyRunning();
        throw err;
      }
    },

    /**
     * Marks now, in this process: one student for the API, or everyone for the command
     * line, which has no request to hold open.
     *
     * @param {{ id?: unknown, role: string }} actor an administrator, or the command line
     * @param {object} [options]
     * @param {unknown} [options.studentId] only this one; everyone if omitted
     * @returns {Promise<null | { marked: number }>} null: that student has no results,
     *   or no account
     */
    async request(actor, { studentId } = {}) {
      if (studentId) return one(actor, studentId);
      let marked = 0;
      for (const id of await everyStudent()) {
        if (await markStudentForRecalculation(id, { now: clock.now() })) marked += 1;
      }
      await audit(actor, { marked });
      return { marked };
    },
  };
}
