/**
 * A student's stored facts joined with what is available now. Statuses are derived
 * here on every read; none is stored (docs/evidence-rules.md §4).
 */
import { EvidenceState, SkillEvidence } from '@proofwork/shared/models';
import { ACTIVE_RULES_VERSION, deriveStatus, rulesFor } from '@proofwork/shared/evidence';
import { loadAvailability } from '../challenges/evidenceAccess.js';

export async function loadEvidence(studentId) {
  const [state, rows, availability] = await Promise.all([
    EvidenceState.findOne({ studentId }).lean(),
    SkillEvidence.find({ studentId }).lean(),
    loadAvailability(),
  ]);
  return { state, rows: new Map(rows.map((r) => [String(r.skillId), r])), availability };
}

/** The status of one skill, and what it was derived from. */
export function standing({ rows, availability, state }, skillId, claimed) {
  const id = String(skillId);
  const row = rows.get(id) ?? null;
  const rules = rulesFor(row?.rulesVersion ?? state?.rulesVersion ?? ACTIVE_RULES_VERSION);
  const available = availability.get(id) ?? 0;
  return {
    row,
    rules,
    available,
    status: deriveStatus({ claimed, facts: row, available, rules }),
  };
}

/**
 * The status of each claimed skill.
 *
 * @returns {Promise<Map<string, string>>} by skill id
 */
export async function claimedStatuses(studentId, skillIds) {
  const evidence = await loadEvidence(studentId);
  return new Map(skillIds.map((id) => [String(id), standing(evidence, id, true).status]));
}
