/**
 * Pages of the contributions held inside one evidence row, newest first. The row is
 * bounded by the number of challenges, so it is paged in memory.
 */
import { decodeCursor, encodeCursor } from '../../lib/cursor.js';

const sortKey = (c) => `${new Date(c.submittedAt).toISOString()}|${c.challengeId}`;

export function pageContributions(contributions, { secret, scope, cursor, limit }) {
  let ordered = [...contributions].sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : -1));
  if (cursor) {
    const { sortValue, id } = decodeCursor(secret, scope, cursor);
    const before = `${sortValue}|${id}`;
    ordered = ordered.filter((c) => sortKey(c) < before);
  }
  const page = ordered.slice(0, limit);
  const last = page.at(-1);
  return {
    page,
    meta: {
      limit,
      nextCursor:
        ordered.length > limit
          ? encodeCursor(secret, scope, { sortValue: last.submittedAt, id: last.challengeId })
          : null,
    },
  };
}
