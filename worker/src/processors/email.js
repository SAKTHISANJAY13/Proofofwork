import { UnrecoverableError } from 'bullmq';
import { AuthToken, Organization, OrganizationInvite, User } from '@proofwork/shared/models';
import { AUTH_TOKEN_PURPOSE, INVITE_STATUS, ORG_STATUS } from '@proofwork/shared/constants';
import { EMAIL_TEMPLATES, emailJobSchema } from '@proofwork/shared/queues';
import { hmac, openSealed, sha256 } from '@proofwork/shared/crypto';
import { loggableError } from '@proofwork/shared/logging';
import { renderEmail } from '../email/templates.js';
import { EmailTransportError } from '../email/transport.js';

const RECIPIENT_LIMIT_PER_HOUR = 5;
/** Under the worker's 15 s shutdown limit. */
const SEND_TIMEOUT_MS = 10_000;

/** The templates whose link works only while its stored token does. */
const TOKEN_PURPOSE = Object.freeze({
  [EMAIL_TEMPLATES.VERIFY_EMAIL]: AUTH_TOKEN_PURPOSE.VERIFY_EMAIL,
  [EMAIL_TEMPLATES.RESET_PASSWORD]: AUTH_TOKEN_PURPOSE.RESET_PASSWORD,
});

/** An organization email is only true while the organization still has this status. */
const REQUIRED_ORG_STATUS = Object.freeze({
  [EMAIL_TEMPLATES.ORG_APPROVED]: ORG_STATUS.ACTIVE,
  [EMAIL_TEMPLATES.ORG_REJECTED]: ORG_STATUS.REJECTED,
  [EMAIL_TEMPLATES.ORG_INVITE]: ORG_STATUS.ACTIVE,
});

/**
 * Processes one email job:
 *   1. validate the payload (same schema the API used to enqueue it)
 *   2. find the recipient: a user by userId, or the address on an invitation. A
 *      deleted account, or an invitation that is no longer pending, drops the job
 *   3. organization emails: drop them if the organization is gone or has moved on
 *   4. per-address cap (5 emails/hour across all templates) against inbox flooding
 *   (before 4) a verification or reset link whose token was used, replaced or has
 *      expired is dropped
 *   5. decrypt the token (AES-GCM; fails loudly if tampered with), render, send
 *
 * Every check runs again on every attempt. Delivery is at least once: a worker that
 * dies after the transport accepted a message sends it again.
 *
 * Job data is never logged. A failure leaves only fixed text and a code: BullMQ keeps
 * a retrying job's error message in Redis, and a provider's could name the recipient.
 * Returns a small status object for tests and monitoring.
 */
const defaultFindUser = (userId) => User.findById(userId).select('email fullName').lean();
const defaultFindOrganization = (orgId) =>
  Organization.findById(orgId).select('name status').lean();
const defaultFindInvite = (inviteId) =>
  OrganizationInvite.findById(inviteId).select('orgId email role status expiresAt').lean();
const defaultFindToken = (filter, now) =>
  AuthToken.exists({ ...filter, usedAt: null, expiresAt: { $gt: now } });

export function createEmailProcessor({
  env,
  logger,
  transport,
  redis,
  jobKey,
  findUser = defaultFindUser,
  findOrganization = defaultFindOrganization,
  findInvite = defaultFindInvite,
  findToken = defaultFindToken,
  clock = { now: () => new Date() },
  record = async () => {},
  sendTimeoutMs = SEND_TIMEOUT_MS,
}) {
  async function drop(job, data, reason, message, level = 'info') {
    logger[level]({ jobId: job.id, template: data.template }, message);
    await record(data.template, 'dropped');
    return { status: 'dropped', reason };
  }

  /** The payload and its token, or an error that is never retried. */
  function read(job) {
    try {
      const data = emailJobSchema.parse(job.data);
      const token = data.sealedToken ? openSealed(jobKey, data.sealedToken) : undefined;
      return { data, token };
    } catch {
      throw new UnrecoverableError('Email job rejected: invalid payload or token');
    }
  }

  /** Hand the message over, giving up on a transport that doesn't answer. */
  async function deliver(message) {
    const signal = AbortSignal.timeout(sendTimeoutMs);
    const late = new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new EmailTransportError('TIMEOUT')));
    });
    await Promise.race([transport.send({ ...message, signal }), late]);
  }

  async function send(job, data, token) {
    let recipient; // { email, fullName? }
    let invite;
    if (data.template === EMAIL_TEMPLATES.ORG_INVITE) {
      invite = await findInvite(data.inviteId);
      if (invite?.status !== INVITE_STATUS.PENDING || invite.expiresAt <= clock.now()) {
        return drop(job, data, 'invite_unusable', 'Email dropped: invitation no longer usable');
      }
      recipient = { email: invite.email };
    } else {
      recipient = await findUser(data.userId);
      if (!recipient) {
        return drop(job, data, 'user_not_found', 'Email dropped: recipient no longer exists');
      }
    }

    const orgId = invite?.orgId ?? data.orgId;
    let organization;
    if (orgId) {
      organization = await findOrganization(String(orgId));
      if (organization?.status !== REQUIRED_ORG_STATUS[data.template]) {
        return drop(job, data, 'organization_changed', 'Email dropped: organization has changed');
      }
    }

    const purpose = TOKEN_PURPOSE[data.template];
    if (
      purpose &&
      !(await findToken({ userId: data.userId, purpose, tokenHash: sha256(token) }, clock.now()))
    ) {
      return drop(job, data, 'token_unusable', 'Email dropped: its link no longer works');
    }

    // Keyed by address (an invitee may have no account), hashed so Redis holds none.
    const capKey = `email-cap:${hmac(jobKey, 'email-cap', recipient.email.toLowerCase())}`;
    const [[, count]] = await redis.multi().incr(capKey).pexpire(capKey, 3_600_000, 'NX').exec();
    if (count > RECIPIENT_LIMIT_PER_HOUR) {
      return drop(
        job,
        data,
        'recipient_cap',
        'Email dropped: per-recipient hourly cap reached',
        'warn',
      );
    }

    const { subject, text } = renderEmail(data.template, {
      fullName: recipient.fullName,
      appBaseUrl: env.APP_BASE_URL,
      token,
      organizationName: organization?.name,
      role: invite?.role,
    });
    try {
      await deliver({
        to: recipient.email,
        subject,
        text,
        idempotencyKey: hmac(jobKey, 'email-idempotency', `${job.id}:${job.timestamp}`),
      });
    } catch (err) {
      // Nothing was sent, so this attempt doesn't count towards the cap.
      await redis
        .multi()
        .decr(capKey)
        .pexpire(capKey, 3_600_000, 'NX')
        .exec()
        .catch(() => {});
      throw err;
    }
    logger.info({ jobId: job.id, template: data.template }, 'Email accepted for delivery');
    await record(data.template, 'accepted');
    return { status: 'sent' };
  }

  return async function processEmailJob(job) {
    const { data, token } = read(job);
    try {
      return await send(job, data, token);
    } catch (err) {
      const permanent = err instanceof EmailTransportError && err.permanent;
      const final = permanent || (job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1);
      const kind = [err?.name ?? 'Error', err?.code].filter(Boolean).join(' ');
      logger[final ? 'error' : 'warn'](
        { jobId: job.id, template: data.template, kind },
        final ? 'Email permanently failed' : 'Email attempt failed; it will be retried',
      );
      await record(data.template, final ? 'failed' : 'retried');
      const safe = loggableError(`Email could not be sent (${kind})`);
      if (permanent) throw new UnrecoverableError(safe.message);
      throw safe;
    }
  };
}
