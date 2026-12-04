import { EvidenceRebuild, EvidenceState, Submission } from '@proofwork/shared/models';
import { SUBMISSION_STATE } from '@proofwork/shared/constants';
import { toRebuildView } from '../evidence/rebuildView.js';

/** null when it can't be read: never a zero that means "no idea". */
const orNull = async (read) => {
  try {
    return await read();
  } catch {
    return null;
  }
};

const up = async (ping) => ((await orNull(ping)) ? 'up' : 'down');

/**
 * A snapshot of the platform for administrators (docs/api-contracts.md §12). Each
 * part is read separately, so one outage doesn't hide the rest. No host, address,
 * credential or configuration value is included.
 *
 * @param {object} deps
 * @param {{ pingDb: Function, pingRedis: Function }} deps.health
 * @param {{ workers: Function, queues: Function }} deps.probe
 */
export function createOperationsService({ clock, health, probe }) {
  async function submissions() {
    const queued = { state: SUBMISSION_STATE.QUEUED };
    const processing = { state: SUBMISSION_STATE.PROCESSING };
    const [waiting, oldest, running, expired, internalErrors] = await Promise.all([
      Submission.countDocuments(queued),
      Submission.findOne(queued, { createdAt: 1 }).sort({ createdAt: 1 }).lean(),
      Submission.countDocuments(processing),
      Submission.countDocuments({ ...processing, 'lease.expiresAt': { $lte: clock.now() } }),
      Submission.countDocuments({ state: SUBMISSION_STATE.INTERNAL_ERROR }),
    ]);
    return {
      queued: waiting,
      oldestQueuedAt: oldest?.createdAt ?? null,
      processing: running,
      leaseExpired: expired,
      internalErrors,
    };
  }

  async function evidence() {
    const pending = { dueAt: { $ne: null } };
    const [waiting, failing, rebuild] = await Promise.all([
      EvidenceState.countDocuments(pending),
      EvidenceState.countDocuments({ ...pending, failures: { $gt: 0 } }),
      EvidenceRebuild.findOne().sort({ requestedAt: -1 }).lean(),
    ]);
    return { pending: waiting, failing, rebuild: rebuild ? toRebuildView(rebuild) : null };
  }

  return {
    async snapshot() {
      const [database, redis, workers, queues, work, derived] = await Promise.all([
        up(() => health.pingDb()),
        up(() => health.pingRedis()),
        orNull(() => probe.workers()),
        orNull(() => probe.queues()),
        orNull(submissions),
        orNull(evidence),
      ]);
      return {
        checkedAt: clock.now(),
        api: { database, redis },
        workers: workers && [...workers].sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
        queues,
        submissions: work,
        evidence: derived,
      };
    },
  };
}
