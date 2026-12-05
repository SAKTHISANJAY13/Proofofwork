import { EmailStat } from '@proofwork/shared/models';
import { EMAIL_TEMPLATES } from '@proofwork/shared/queues';

// Checked here too: an upsert through updateOne doesn't run the model's validators.
const TEMPLATES = new Set(Object.values(EMAIL_TEMPLATES));

/**
 * Count one outcome. Never rejects: failing to count must not fail the job, which
 * would send the email again.
 *
 * @returns {(template: string, outcome: 'accepted' | 'retried' | 'failed' | 'dropped') => Promise<void>}
 */
export function createEmailRecorder({ logger, clock = { now: () => new Date() } }) {
  return async function record(template, outcome) {
    if (!TEMPLATES.has(template)) {
      // Not logged: an unknown value could be anything, an address included.
      logger.warn({ outcome }, 'Could not count an email: unknown template');
      return;
    }
    try {
      const day = clock.now().toISOString().slice(0, 10);
      const write = () =>
        EmailStat.updateOne({ day, template }, { $inc: { [outcome]: 1 } }, { upsert: true });
      // Two first counts of a day at once: the loser finds the row on its second try.
      await write().catch((err) => (err.code === 11000 ? write() : Promise.reject(err)));
    } catch (err) {
      logger.warn({ template, outcome, err }, 'Could not count an email');
    }
  };
}
