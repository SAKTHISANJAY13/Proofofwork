import { validationJobSchema } from '@proofwork/shared/queues';

/** Names and codes only: a message could quote what was being processed. */
const kindOf = (err) => ({ err: err?.name ?? String(err), code: err?.code });

/**
 * One validation job. There is nothing to claim: checking a version twice records
 * two results and validates it once. A job that fails is simply dropped; the sweep
 * queues the version again.
 *
 * @param {object} options
 * @param {(id: string, options: { signal: AbortSignal }) => Promise<unknown>} options.validate
 * @param {() => Promise<boolean>} options.admit false while the sandbox can't be used
 * @param {(err: unknown) => Promise<unknown>} options.assess told of every failure, so
 *   that a broken sandbox is noticed
 */
export function createValidationProcessor({ validate, admit, assess, logger }) {
  const stopped = new AbortController();

  /** @returns {Promise<'ignored' | 'waiting' | 'checked' | 'failed'>} */
  async function process(job) {
    const parsed = validationJobSchema.safeParse(job.data);
    if (!parsed.success) {
      logger.error({ jobId: job.id }, 'Ignoring an invalid validation job');
      return 'ignored';
    }
    const { challengeVersionId } = parsed.data;
    if (stopped.signal.aborted) return 'ignored';
    if (!(await admit())) return 'waiting';
    try {
      const outcome = await validate(challengeVersionId, { signal: stopped.signal });
      return outcome ? 'checked' : 'ignored';
    } catch (err) {
      logger.warn({ challengeVersionId, ...kindOf(err) }, 'A version couldn’t be checked');
      if (!stopped.signal.aborted) await assess(err);
      return 'failed';
    }
  }

  return {
    process,
    stop: () => stopped.abort(new Error('SHUTDOWN')),
  };
}
