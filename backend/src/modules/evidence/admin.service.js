import { EvidenceRebuild, EvidenceState, Skill } from '@proofwork/shared/models';
import { SKILL_KIND, SKILL_STATUS } from '@proofwork/shared/constants';
import { ACTIVE_RULES_VERSION, rulesFor } from '@proofwork/shared/evidence';
import { AppError } from '../../lib/AppError.js';
import { loadAvailability, skillsDroppingBelow } from '../challenges/evidenceAccess.js';
import { toRebuildView } from './rebuildView.js';

const minimum = () => rulesFor(ACTIVE_RULES_VERSION).demonstrated.minAvailable;

/** How evidence is doing, for administrators. Counts only: no student is named. */
export function createEvidenceAdmin() {
  const pending = { dueAt: { $ne: null } };
  return {
    async overview() {
      const [students, waiting, failing, outdated, oldest, availability, skills, rebuild] =
        await Promise.all([
          EvidenceState.countDocuments(),
          EvidenceState.countDocuments(pending),
          EvidenceState.countDocuments({ ...pending, failures: { $gt: 0 } }),
          EvidenceState.countDocuments({ rulesVersion: { $ne: ACTIVE_RULES_VERSION } }),
          EvidenceState.findOne(pending, { dueAt: 1 }).sort({ dueAt: 1 }).lean(),
          loadAvailability(),
          Skill.find(
            { status: SKILL_STATUS.ACTIVE, kind: { $ne: SKILL_KIND.CLAIM_ONLY } },
            { name: 1, slug: 1 },
          )
            .sort({ nameKey: 1 })
            .lean(),
          EvidenceRebuild.findOne().sort({ requestedAt: -1 }).lean(),
        ]);
      return {
        rulesVersion: ACTIVE_RULES_VERSION,
        students: { total: students, pending: waiting, failing, outdatedRules: outdated },
        oldestPendingAt: oldest?.dueAt ?? null,
        requiredAvailable: minimum(),
        rebuild: rebuild ? toRebuildView(rebuild) : null,
        availability: skills.map((s) => ({
          name: s.name,
          slug: s.slug,
          available: availability.get(String(s._id)) ?? 0,
        })),
      };
    },

    async archiveImpact(challengeId) {
      const skills = await skillsDroppingBelow(challengeId, minimum());
      if (!skills) throw new AppError('NOT_FOUND', 404, 'Challenge not found.');
      return { requiredAvailable: minimum(), skills };
    },
  };
}
