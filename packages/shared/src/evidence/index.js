/** Skill evidence (docs/evidence-rules.md): the pure engine and its rules. */
export { computeSkillEvidence, eligibleAssessments } from './compute.js';
export {
  REQUIREMENT,
  countAvailability,
  deriveStatus,
  isStale,
  requirementsFor,
} from './status.js';
export { ACTIVE_RULES_VERSION, rulesFor } from './rules/index.js';
export {
  countStudentsWithResults,
  forgetRebuildCursor,
  markStudentForRecalculation,
  runRebuildBatch,
} from './rebuild.js';
export { markAllEvidenceDue, markEvidenceDue, requestRecalculation } from './mark.js';
export { findDueEvidence, recalculateEvidence, recordRecalculationFailure } from './recalculate.js';
