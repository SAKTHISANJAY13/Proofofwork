import { Submission } from '@proofwork/shared/models';

/**
 * Account deletion (R5: hard delete): the source code and everything about each
 * submission go, including any claim in progress. A queue job or worker still holding
 * an id afterwards matches nothing, and no update can recreate a record.
 */
export const removeSubmissions = ({ userId, session }) =>
  Submission.deleteMany({ studentId: userId }, { session });
