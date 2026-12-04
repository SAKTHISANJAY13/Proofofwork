/** A rebuild's progress. Never its cursor, which is an account id. */
export function toRebuildView(job) {
  return {
    status: job.status,
    total: job.total,
    marked: job.marked,
    failed: job.failed,
    requestedAt: job.requestedAt,
    startedAt: job.startedAt ?? null,
    completedAt: job.completedAt ?? null,
  };
}
