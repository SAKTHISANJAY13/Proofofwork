import mongoose from 'mongoose';
import { CandidateNote, SavedCandidate, Skill } from '@proofwork/shared/models';
import { SKILL_CATEGORIES } from '@proofwork/shared/constants';
import { deriveStatus, rulesFor } from '@proofwork/shared/evidence';
import { systemClock } from '../../lib/clock.js';
import { decodeCursor, encodeCursor } from '../../lib/cursor.js';
import { loadAvailability } from '../challenges/evidenceAccess.js';
import { rowsOfStudents } from '../evidence/discovery.js';
import { visibleStudents } from '../students/candidateAccess.js';
import { memberNames } from './memberNames.js';
import { asActiveMember, lockCandidate } from './shortlist.access.js';
import { toSavedEntry, toSavedSkill, toUnavailableEntry } from './shortlist.serializers.js';

const toId = (id) => new mongoose.Types.ObjectId(String(id));
const order = (skill) => SKILL_CATEGORIES.indexOf(skill.category);
const byCategoryThenName = (a, b) =>
  order(a.skill) - order(b.skill) || a.skill.nameKey.localeCompare(b.skill.nameKey);

/** @returns {Promise<Map<string, object[]>>} assessed-or-better skills by student id */
async function assessedSkills(studentIds) {
  const [rows, availability] = await Promise.all([rowsOfStudents(studentIds), loadAvailability()]);
  const skills = await Skill.find({ _id: { $in: rows.map((r) => r.skillId) } }).lean();
  const skillOf = new Map(skills.map((s) => [String(s._id), s]));
  const byStudent = new Map();
  const found = rows
    .flatMap((row) => {
      const skill = skillOf.get(String(row.skillId));
      return skill ? [{ row, skill }] : [];
    })
    .sort(byCategoryThenName);
  for (const { row, skill } of found) {
    const status = deriveStatus({
      claimed: false,
      facts: row,
      available: availability.get(String(skill._id)) ?? 0,
      rules: rulesFor(row.rulesVersion),
    });
    const id = String(row.studentId);
    byStudent.set(id, [...(byStudent.get(id) ?? []), toSavedSkill(skill, status)]);
  }
  return byStudent;
}

/** @returns {Promise<Map<string, number>>} */
async function noteCounts(orgId, studentIds) {
  const counts = await CandidateNote.aggregate([
    { $match: { orgId: toId(orgId), studentId: { $in: studentIds } } },
    { $group: { _id: '$studentId', count: { $sum: 1 } } },
  ]);
  return new Map(counts.map((c) => [String(c._id), c.count]));
}

/**
 * An organization's shortlist. Every query names the organization of the caller's own
 * membership; what is shown about a candidate is looked up live.
 */
export function createShortlistService({ env, clock = systemClock }) {
  return {
    /** Newest first. */
    async list(orgId, { cursor, limit }) {
      const scope = `shortlist:${orgId}`;
      const filter = { orgId };
      if (cursor) {
        const { sortValue, id } = decodeCursor(env.TOKEN_HMAC_SECRET, scope, cursor);
        const at = new Date(sortValue);
        filter.$or = [{ createdAt: { $lt: at } }, { createdAt: at, _id: { $lt: toId(id) } }];
      }
      const found = await SavedCandidate.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean();
      const page = found.slice(0, limit);

      const seen = await visibleStudents(page.map((e) => e.studentId));
      const shown = page.filter((e) => seen.has(String(e.studentId))).map((e) => e.studentId);
      const [names, counts, skills] = await Promise.all([
        memberNames(
          orgId,
          page.map((e) => e.savedBy),
        ),
        noteCounts(orgId, shown),
        assessedSkills(shown),
      ]);

      const items = page.map((entry) => {
        const id = String(entry.studentId);
        if (!seen.has(id)) return toUnavailableEntry(entry);
        return toSavedEntry({
          entry,
          seen: seen.get(id),
          savedBy: names.get(String(entry.savedBy)) ?? null,
          noteCount: counts.get(id) ?? 0,
          skills: skills.get(id) ?? [],
        });
      });
      const last = page.at(-1);
      return {
        items,
        meta: {
          limit,
          nextCursor:
            found.length > limit
              ? encodeCursor(env.TOKEN_HMAC_SECRET, scope, {
                  sortValue: last.createdAt,
                  id: last._id,
                })
              : null,
        },
      };
    },

    /** Saving twice changes nothing: the first save's author and time stay. */
    async save(userId, orgId, studentId) {
      await asActiveMember(userId, orgId, async (session) => {
        await lockCandidate(studentId, session);
        if (await SavedCandidate.exists({ orgId, studentId }).session(session)) return;
        await SavedCandidate.create(
          [{ orgId, studentId, savedBy: userId, createdAt: clock.now() }],
          {
            session,
          },
        );
      });
    },

    /**
     * Removing someone who isn't there is not an error. Works for a candidate who can
     * no longer be seen. Notes are kept, unreachable until they are saved again (P12-1).
     */
    async remove(userId, orgId, studentId) {
      await asActiveMember(userId, orgId, (session) =>
        SavedCandidate.deleteOne({ orgId, studentId }, { session }),
      );
    },

    /** Which of these candidates the organization has saved. */
    async savedAmong(orgId, studentIds) {
      const found = await SavedCandidate.find(
        { orgId, studentId: { $in: studentIds } },
        { studentId: 1 },
      ).lean();
      return new Set(found.map((e) => String(e.studentId)));
    },
  };
}
