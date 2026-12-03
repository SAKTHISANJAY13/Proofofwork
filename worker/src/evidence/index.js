/**
 * The jobs role's part of evidence: recalculate the students marked as due. It needs
 * only the MongoDB connection the caller opened; there is no queue.
 */
import { EVIDENCE_TIMING } from '@proofwork/shared/constants';
import {
  findDueEvidence,
  recalculateEvidence,
  recordRecalculationFailure,
} from '@proofwork/shared/evidence';
import { createLoop } from '../submissions/loop.js';

const systemClock = Object.freeze({ now: () => new Date() });

/**
 * One turn: every student due now, in batches, one at a time. A failure for one is
 * recorded and doesn't hold up the others.
 *
 * @param {object} options
 * @param {() => boolean} [options.stopping] checked between students
 */
export function createEvidenceSweep({
  clock,
  logger,
  stopping = () => false,
  batch = EVIDENCE_TIMING.BATCH,
  recalculate = recalculateEvidence,
}) {
  return async function sweep() {
    let updated = 0;
    for (;;) {
      const due = await findDueEvidence({ now: clock.now(), limit: batch });
      for (const { _id } of due) {
        if (stopping()) return updated;
        try {
          if (await recalculate(_id, { now: clock.now() })) updated += 1;
        } catch (err) {
          logger.error(
            { evidenceStateId: String(_id), err: err?.name, code: err?.code },
            'Could not recalculate evidence',
          );
          // Moves it off the due list. If this fails too, the turn ends and the next retries.
          await recordRecalculationFailure(_id, err, { now: clock.now() });
        }
      }
      if (due.length < batch) return updated;
    }
  };
}

export function createEvidenceUpdates({ env, logger, clock = systemClock }) {
  let stopped = false;
  const sweep = createEvidenceSweep({ clock, logger, stopping: () => stopped });
  const loop = createLoop({
    task: async () => {
      const updated = await sweep();
      if (updated > 0) logger.info({ students: updated }, 'Evidence recalculated');
    },
    intervalMs: env.EVIDENCE_INTERVAL_MS,
    onError: (err) => logger.error({ err: err.name, code: err.code }, 'Evidence sweep failed'),
  });
  return {
    start() {
      stopped = false;
      loop.start();
    },
    async stop() {
      stopped = true;
      await loop.stop();
    },
  };
}
