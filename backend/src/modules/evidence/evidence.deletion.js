import { forgetRebuildCursor } from '@proofwork/shared/evidence';
import { EvidenceState, SkillEvidence } from '@proofwork/shared/models';

/** Account deletion (R5): everything derived from the student's results. */
export const removeSkillEvidence = ({ userId, session }) =>
  SkillEvidence.deleteMany({ studentId: userId }, { session });

/**
 * The state is what a recalculation writes first, so one running now conflicts with
 * this and one of the two runs again. A recalculation never creates a state.
 */
export const removeEvidenceState = ({ userId, session }) =>
  EvidenceState.deleteMany({ studentId: userId }, { session });

export const removeRebuildCursor = ({ userId, session }) =>
  forgetRebuildCursor(userId, { session });
