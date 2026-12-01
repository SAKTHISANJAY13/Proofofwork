import { Evaluation } from '@proofwork/shared/models';

/**
 * The stored result of each completed submission among these. The caller must already
 * have established that they are the reader's own; the owner is matched here as well.
 * Evaluations are written by the worker and only read here.
 *
 * @param {object[]} submissions
 * @param {object} [options]
 * @param {boolean} [options.detail] the whole result, not only the test counts
 * @returns {Promise<(submission: object) => object | null>}
 */
export async function resultsOf(submissions, { detail = false } = {}) {
  const completed = submissions.filter((s) => s.evaluationId);
  if (completed.length === 0) return () => null;

  const query = Evaluation.find({
    _id: { $in: completed.map((s) => s.evaluationId) },
    studentId: { $in: completed.map((s) => s.studentId) },
  });
  if (!detail) query.select('submissionId testsPassed testsTotal');
  const byId = new Map((await query.lean()).map((e) => [String(e._id), e]));

  return (submission) => {
    const found = byId.get(String(submission.evaluationId));
    return found && String(found.submissionId) === String(submission._id) ? found : null;
  };
}
