import { Organization, OrganizationInvite, User } from '@proofwork/shared/models';
import { INVITE_STATUS, ORG_STATUS } from '@proofwork/shared/constants';
import { EMAIL_TEMPLATES, emailJobSchema } from '@proofwork/shared/queues';
import { hmac, openSealed } from '@proofwork/shared/crypto';
import { renderEmail } from '../email/templates.js';

const RECIPIENT_LIMIT_PER_HOUR = 5;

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
 *   5. decrypt the token (AES-GCM; fails loudly if tampered with), render, send
 *
 * Job data is never logged. Returns a small status object for tests and monitoring.
 */
const defaultFindUser = (userId) => User.findById(userId).select('email fullName').lean();
const defaultFindOrganization = (orgId) =>
  Organization.findById(orgId).select('name status').lean();
const defaultFindInvite = (inviteId) =>
  OrganizationInvite.findById(inviteId).select('orgId email role status expiresAt').lean();

export function createEmailProcessor({
  env,
  logger,
  transport,
  redis,
  jobKey,
  findUser = defaultFindUser,
  findOrganization = defaultFindOrganization,
  findInvite = defaultFindInvite,
  clock = { now: () => new Date() },
}) {
  function drop(job, data, reason, message, level = 'info') {
    logger[level]({ jobId: job.id, template: data.template }, message);
    return { status: 'dropped', reason };
  }

  return async function processEmailJob(job) {
    const data = emailJobSchema.parse(job.data);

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

    const token = data.sealedToken ? openSealed(jobKey, data.sealedToken) : undefined;
    const { subject, text } = renderEmail(data.template, {
      fullName: recipient.fullName,
      appBaseUrl: env.APP_BASE_URL,
      token,
      organizationName: organization?.name,
      role: invite?.role,
    });
    await transport.send({ to: recipient.email, subject, text });
    logger.info({ jobId: job.id, template: data.template }, 'Email sent');
    return { status: 'sent' };
  };
}
