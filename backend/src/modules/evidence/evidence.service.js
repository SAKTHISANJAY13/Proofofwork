import { Skill } from '@proofwork/shared/models';
import { SKILL_CATEGORIES } from '@proofwork/shared/constants';
import { ACTIVE_RULES_VERSION } from '@proofwork/shared/evidence';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import { challengeLabels } from '../challenges/evidenceAccess.js';
import { claimsOf } from '../students/claimAccess.js';
import {
  OWN_DISCLAIMER,
  toCalculation,
  toEvidenceSkill,
  toOwnContribution,
  toTotals,
} from './evidence.serializers.js';
import { pageContributions } from './pagination.js';
import { loadEvidence, standing } from './statuses.js';

const order = (skill) => SKILL_CATEGORIES.indexOf(skill.category);
const byCategoryThenName = (a, b) => order(a) - order(b) || a.nameKey.localeCompare(b.nameKey);

/** A student reading their own evidence. Nothing here writes anything. */
export function createEvidenceService({ env, clock = systemClock }) {
  async function own(studentId) {
    const [claims, evidence] = await Promise.all([claimsOf(studentId), loadEvidence(studentId)]);
    const view = (skill) =>
      toEvidenceSkill({
        skill,
        claimed: claims.has(String(skill._id)),
        standing: standing(evidence, skill._id, claims.has(String(skill._id))),
        now: clock.now(),
      });
    return { claims, evidence, view };
  }

  return {
    /** Every skill that is claimed or has evidence: bounded by the taxonomy. */
    async summary(studentId) {
      const { claims, evidence, view } = await own(studentId);
      const ids = [...new Set([...claims.keys(), ...evidence.rows.keys()])];
      const skills = await Skill.find({ _id: { $in: ids } }).lean();
      const views = skills.sort(byCategoryThenName).map(view);
      return {
        rulesVersion: evidence.state?.rulesVersion ?? ACTIVE_RULES_VERSION,
        calculation: toCalculation(evidence.state),
        disclaimer: OWN_DISCLAIMER,
        totals: toTotals(views, evidence.rows.values()),
        skills: views,
      };
    },

    async skillDetail(studentId, slug, { cursor, limit }) {
      const skill = await Skill.findOne({ slug }).lean();
      const { claims, evidence, view } = await own(studentId);
      const row = skill && evidence.rows.get(String(skill._id));
      if (!skill || (!row && !claims.has(String(skill._id)))) {
        throw new AppError('NOT_FOUND', 404, 'You have no claim or evidence for this skill.');
      }
      const { page, meta } = pageContributions(row?.contributions ?? [], {
        secret: env.TOKEN_HMAC_SECRET,
        scope: `evidence:${studentId}:${skill._id}`,
        cursor,
        limit,
      });
      const labels = await challengeLabels(page.map((c) => c.challengeVersionId));
      return {
        data: {
          ...view(skill),
          calculation: toCalculation(evidence.state),
          disclaimer: OWN_DISCLAIMER,
          contributions: page.map((c) =>
            toOwnContribution(c, labels.get(String(c.challengeVersionId))),
          ),
        },
        meta,
      };
    },
  };
}
