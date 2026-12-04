import { Skill } from '@proofwork/shared/models';
import { EVIDENCE_STATUS, SKILL_CATEGORIES } from '@proofwork/shared/constants';
import { ACTIVE_RULES_VERSION, deriveStatus, rulesFor } from '@proofwork/shared/evidence';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import { decodeCursor, encodeCursor } from '../../lib/cursor.js';
import { challengeLabels, loadAvailability } from '../challenges/evidenceAccess.js';
import { findStudentsByEvidence, rowsFor } from '../evidence/discovery.js';
import { pageContributions } from '../evidence/pagination.js';
import { loadEvidence, standing } from '../evidence/statuses.js';
import { visibleStudent, visibleStudentStages } from '../students/candidateAccess.js';
import { claimsOf } from '../students/claimAccess.js';
import {
  toCandidate,
  toCandidateSkill,
  toMatchedSkill,
  toPassedChallenge,
  toSearchResult,
} from './candidates.serializers.js';

/** Every reason not to show someone looks the same. */
const unavailable = () => new AppError('NOT_FOUND', 404, 'This candidate is not available.');

const order = (skill) => SKILL_CATEGORIES.indexOf(skill.category);
const byCategoryThenName = (a, b) => order(a) - order(b) || a.nameKey.localeCompare(b.nameKey);

/**
 * Candidate discovery for ACTIVE organizations. Visibility is checked live on every
 * request; nothing here writes anything. `shortlist` only answers which candidates
 * the caller's organization has saved.
 */
export function createCandidatesService({ env, clock = systemClock, shortlist }) {
  async function chosenSkills(slugs) {
    const found = await Skill.find({ slug: { $in: slugs } }).lean();
    const bySlug = new Map(found.map((s) => [s.slug, s]));
    const unknown = slugs.filter((s) => !bySlug.has(s));
    if (unknown.length) {
      throw new AppError('VALIDATION_ERROR', 400, 'Request validation failed', [
        { path: 'skill', message: 'Unknown skill.' },
      ]);
    }
    return slugs.map((s) => bySlug.get(s));
  }

  /** The student, or the one 404; with their claims and stored evidence. */
  async function load(studentId) {
    const seen = await visibleStudent(studentId);
    if (!seen) throw unavailable();
    const [claims, evidence] = await Promise.all([claimsOf(studentId), loadEvidence(studentId)]);
    const view = (skill) => {
      const claimed = claims.has(String(skill._id));
      return toCandidateSkill({
        skill,
        claimed,
        standing: standing(evidence, skill._id, claimed),
        now: clock.now(),
      });
    };
    return { ...seen, claims, evidence, view };
  }

  return {
    async search({ skill: slugs, status, cursor, limit }, orgId) {
      const skills = await chosenSkills(slugs);
      const skillIds = skills.map((s) => s._id);
      // The order of the first skill decides the order of the list, so it is part of
      // what a cursor belongs to.
      const scope = `candidates:${status}:${slugs.join(',')}`;
      let after = null;
      if (cursor) {
        const { sortValue, id } = decodeCursor(env.TOKEN_HMAC_SECRET, scope, cursor);
        after = { uniquePassed: sortValue, studentId: id };
      }
      const empty = { items: [], meta: { limit, nextCursor: null } };

      const availability = await loadAvailability();
      const available = (id) => availability.get(String(id)) ?? 0;
      const { minAvailable } = rulesFor(ACTIVE_RULES_VERSION).demonstrated;
      const nobodyCan =
        status === EVIDENCE_STATUS.DEMONSTRATED &&
        skillIds.some((id) => available(id) < minAvailable);
      if (nobodyCan) return empty;

      const found = await findStudentsByEvidence({
        skillIds,
        status,
        after,
        limit: limit + 1,
        visibility: visibleStudentStages('studentId'),
      });
      const page = found.slice(0, limit);
      const rows = await rowsFor(
        page.map((p) => p.studentId),
        skillIds,
      );
      const rowOf = new Map(rows.map((r) => [`${r.studentId}:${r.skillId}`, r]));
      const matched = (studentId) =>
        skills.flatMap((s) => {
          const row = rowOf.get(`${studentId}:${s._id}`);
          if (!row) return []; // removed a moment ago
          const derived = deriveStatus({
            claimed: false,
            facts: row,
            available: available(s._id),
            rules: rulesFor(row.rulesVersion),
          });
          return [toMatchedSkill(s, row, derived)];
        });
      const last = page.at(-1);
      const saved = await shortlist.savedAmong(
        orgId,
        page.map((p) => p.studentId),
      );
      return {
        items: page.map((p) =>
          toSearchResult(p, matched(p.studentId), saved.has(String(p.studentId))),
        ),
        meta: {
          limit,
          nextCursor:
            found.length > limit
              ? encodeCursor(env.TOKEN_HMAC_SECRET, scope, {
                  sortValue: last.uniquePassed,
                  id: last.studentId,
                })
              : null,
        },
      };
    },

    async detail(studentId, orgId) {
      const { user, profile, claims, evidence, view } = await load(studentId);
      const ids = [...new Set([...claims.keys(), ...evidence.rows.keys()])];
      const skills = await Skill.find({ _id: { $in: ids } }).lean();
      return toCandidate({
        studentId,
        user,
        profile,
        skills: skills.sort(byCategoryThenName).map(view),
        saved: (await shortlist.savedAmong(orgId, [studentId])).has(String(studentId)),
      });
    },

    /** The challenges passed for one skill. Nothing that wasn't passed. */
    async skillDetail(studentId, slug, { cursor, limit }) {
      const { user, claims, evidence, view } = await load(studentId);
      const skill = await Skill.findOne({ slug }).lean();
      const row = skill && evidence.rows.get(String(skill._id));
      if (!skill || (!row && !claims.has(String(skill._id)))) throw unavailable();
      const { page, meta } = pageContributions(
        (row?.contributions ?? []).filter((c) => c.passed),
        {
          secret: env.TOKEN_HMAC_SECRET,
          scope: `candidate-skill:${studentId}:${skill._id}`,
          cursor,
          limit,
        },
      );
      const labels = await challengeLabels(page.map((c) => c.challengeVersionId));
      return {
        data: {
          studentId: String(studentId),
          fullName: user.fullName,
          skill: view(skill),
          challenges: page.map((c) =>
            toPassedChallenge(c, labels.get(String(c.challengeVersionId))),
          ),
        },
        meta,
      };
    },
  };
}
