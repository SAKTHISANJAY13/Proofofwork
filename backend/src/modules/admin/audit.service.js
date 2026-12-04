import { AuditLog, User } from '@proofwork/shared/models';
import { decodeCursor, encodeCursor } from '../../lib/cursor.js';
import { toAuditView } from './admin.serializers.js';

const CURSOR_SCOPE = 'admin-audit';

/** Audit entries as views, with the names of the accounts that still exist. */
export async function toAuditViews(entries) {
  const ids = entries.flatMap((e) => [e.actorId, e.subjectId]).filter(Boolean);
  const users = await User.find({ _id: { $in: ids } })
    .select('fullName')
    .lean();
  const names = new Map(users.map((u) => [String(u._id), u.fullName]));
  return entries.map((entry) => toAuditView(entry, names));
}

/**
 * Reading the audit trail (Phase 13). There is deliberately no way to add, change or
 * delete an entry here: entries are written by the action they record, in its own
 * transaction.
 */
export function createAuditQueries({ env }) {
  return {
    async list({ action, targetType, targetId, cursor, limit }) {
      const filter = {
        ...(action && { action }),
        ...(targetType && { targetType }),
        ...(targetId && { targetId }),
      };
      if (cursor) {
        const { sortValue, id } = decodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, cursor);
        const before = new Date(sortValue);
        filter.$or = [{ at: { $lt: before } }, { at: before, _id: { $lt: id } }];
      }
      const rows = await AuditLog.find(filter)
        .sort({ at: -1, _id: -1 })
        .limit(limit + 1)
        .lean();
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const nextCursor =
        rows.length > limit
          ? encodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, { sortValue: last.at, id: last._id })
          : null;
      return { items: await toAuditViews(page), meta: { nextCursor, limit } };
    },
  };
}
