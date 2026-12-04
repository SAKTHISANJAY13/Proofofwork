/**
 * What account and organization deletion do to shortlists and notes. The users and
 * organizations modules run these inside their own transaction.
 */
import { CandidateNote, SavedCandidate } from '@proofwork/shared/models';

/** Everything any organization recorded ABOUT this person. */
export async function removeShortlistingOf({ userId, session }) {
  await CandidateNote.deleteMany({ studentId: userId }, { session });
  await SavedCandidate.deleteMany({ studentId: userId }, { session });
}

/** What this person did as a member stays with the organization, without saying who. */
export async function clearShortlistReferences({ userId, session }) {
  await CandidateNote.updateMany({ authorId: userId }, { $set: { authorId: null } }, { session });
  await SavedCandidate.updateMany({ savedBy: userId }, { $set: { savedBy: null } }, { session });
}

export async function removeOrganizationShortlist(orgId, session) {
  await CandidateNote.deleteMany({ orgId }, { session });
  await SavedCandidate.deleteMany({ orgId }, { session });
}
