import { User } from '@proofwork/shared/models';
import { emailJobSchema } from '@proofwork/shared/queues';
import { hmac, openSealed } from '@proofwork/shared/crypto';
import { renderEmail } from '../email/templates.js';

const RECIPIENT_LIMIT_PER_HOUR = 5;

/**
 * Processes one email job:
 *   1. validate the payload (same schema the API used to enqueue it)
 *   2. look up the recipient by userId: if the account was deleted, drop the job
 *   3. per-recipient cap (5 emails/hour across all templates) against inbox flooding
 *   4. decrypt the token (AES-GCM; fails loudly if tampered with), render, send
 *
 * Job data is never logged. Returns a small status object for tests and monitoring.
 */
const defaultFindUser = (userId) => User.findById(userId).select('email fullName').lean();

export function createEmailProcessor({
  env,
  logger,
  transport,
  redis,
  jobKey,
  findUser = defaultFindUser,
}) {
  return async function processEmailJob(job) {
    const data = emailJobSchema.parse(job.data);

    const user = await findUser(data.userId);
    if (!user) {
      logger.info(
        { jobId: job.id, template: data.template },
        'Email dropped: recipient no longer exists',
      );
      return { status: 'dropped', reason: 'user_not_found' };
    }

    const capKey = `email-cap:${hmac(jobKey, 'email-cap', data.userId)}`;
    const [[, count]] = await redis.multi().incr(capKey).pexpire(capKey, 3_600_000, 'NX').exec();
    if (count > RECIPIENT_LIMIT_PER_HOUR) {
      logger.warn(
        { jobId: job.id, template: data.template },
        'Email dropped: per-recipient hourly cap reached',
      );
      return { status: 'dropped', reason: 'recipient_cap' };
    }

    const token = data.sealedToken ? openSealed(jobKey, data.sealedToken) : undefined;
    const { subject, text } = renderEmail(data.template, {
      fullName: user.fullName,
      appBaseUrl: env.APP_BASE_URL,
      token,
    });
    await transport.send({ to: user.email, subject, text });
    logger.info({ jobId: job.id, template: data.template }, 'Email sent');
    return { status: 'sent' };
  };
}
