import { AuditLog, EvidenceState, Submission } from '@proofwork/shared/models';
import { AUDIT_ACTIONS, AUDIT_TARGET_TYPES, SUBMISSION_STATE } from '@proofwork/shared/constants';
import { ACTIVE_RULES_VERSION, requestRecalculation } from '@proofwork/shared/evidence';
import { systemClock } from '../../lib/clock.js';
import { withTransaction } from '../../lib/transaction.js';
import { lockUser } from '../../lib/userGuard.js';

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
            marked,
            rulesVersion: ACTIVE_RULES_VERSION,
          },
          at: clock.now(),
        },
      ],
      { session },
    );

  /**
   * The account is held, so a deletion can't be followed by a new state. `record` runs
   * in the same transaction: anything it writes that names the student is there for a
   * later deletion to clear.
   */
  const markOnce = (studentId, record) =>
    withTransaction(async (session) => {
      if (!(await lockUser(studentId, session))) return false;
      await requestRecalculation(studentId, { now: clock.now(), session });
      await record?.(session);
      return true;
    });

  async function mark(studentId, record) {
    try {
      return await markOnce(studentId, record);
    } catch (err) {
      // A result created the student's first state at the same moment.
      if (err?.code !== 11000) throw err;
      return markOnce(studentId, record);
    }
  }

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

  return {
    /**
     * @param {{ id?: unknown, role: string }} actor an administrator, or the command line
     * @param {object} [options]
     * @param {unknown} [options.studentId] only this one; everyone if omitted
     * @returns {Promise<null | { marked: number }>} null: that student has no results,
     *   or no account
     */
    async request(actor, { studentId } = {}) {
      if (studentId) {
        if (!(await hasResults(studentId))) return null;
        const record = (session) => audit(actor, { studentId, marked: 1 }, session);
        return (await mark(studentId, record)) ? { marked: 1 } : null;
      }
      let marked = 0;
      for (const id of await everyStudent()) if (await mark(id)) marked += 1;
      await audit(actor, { marked });
      return { marked };
    },
  };
}
