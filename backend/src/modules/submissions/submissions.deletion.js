import { Evaluation, Submission } from '@proofwork/shared/models';

/** Account deletion (R5): every result of the student's submissions. */
export const removeEvaluations = ({ userId, session }) =>
  Evaluation.deleteMany({ studentId: userId }, { session });

/**
 * Account deletion (R5: hard delete): the source code and everything about each
 * submission go, including any claim in progress. A queue job or worker still holding
 * an id afterwards matches nothing, and no update can recreate a record. A result
 * being settled at the same time writes the submission too, so one of the two waits
 * or runs again, and neither a submission nor a result is left.
 */
export const removeSubmissions = ({ userId, session }) =>
  Submission.deleteMany({ studentId: userId }, { session });
