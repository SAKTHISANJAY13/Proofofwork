import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { hmac } from '@proofwork/shared/crypto';
import { ADMIN_LIMITS, INSIGHT_LIMITS, SUBMISSION_LIMITS } from '@proofwork/shared/constants';
import { AppError } from '../lib/AppError.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Builds the auth rate limiters (docs/auth-design.md §7).
 *
 * - Keys never contain a plain email address: emails are HMAC'd first.
 * - failClosed limiters return 503 if Redis is unavailable, so brute-force protection
 *   can't be bypassed by taking Redis down.
 * - With no Redis client (unit tests) express-rate-limit's in-memory store is used.
 */
export function createAuthRateLimiters({ env, redis, logger }) {
  const emailKey = (email) => hmac(env.TOKEN_HMAC_SECRET, 'ratelimit-email', String(email ?? ''));
  const ip = (req) => ipKeyGenerator(req.ip ?? '');

  function limiter({ name, windowMs, limit, key, failClosed = true }) {
    const middleware = rateLimit({
      windowMs,
      limit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: key,
      passOnStoreError: !failClosed,
      store: redis
        ? new RedisStore({ prefix: `rl:${name}:`, sendCommand: (...args) => redis.call(...args) })
        : undefined,
      handler: (_req, _res, next) =>
        next(new AppError('RATE_LIMITED', 429, 'Too many requests. Please try again later.')),
      // Route the library's own warnings (e.g. Redis unavailable) into pino.
      logger: logger
        ? {
            error: (err, msg) => logger.warn({ err, limiter: name }, msg),
            warn: (msg) => logger.warn({ limiter: name }, msg),
          }
        : undefined,
    });
    // express-rate-limit passes store failures to next(err) (it never throws).
    // Our own 429 is an AppError and passes through; anything else means the store
    // (Redis) failed, and a fail-closed limiter must answer 503, not let it through.
    return (req, res, next) =>
      middleware(req, res, (err) => {
        if (!err || err instanceof AppError) return next(err);
        return next(new AppError('SERVICE_UNAVAILABLE', 503, 'Service temporarily unavailable'));
      });
  }

  return {
    registerIp: limiter({ name: 'register-ip', windowMs: HOUR, limit: 5, key: ip }),
    registerEmail: limiter({
      name: 'register-email',
      windowMs: HOUR,
      limit: 3,
      key: (req) => emailKey(req.valid.body.email),
    }),
    loginIp: limiter({ name: 'login-ip', windowMs: 15 * MINUTE, limit: 30, key: ip }),
    loginIpEmail: limiter({
      name: 'login-ip-email',
      windowMs: 15 * MINUTE,
      limit: 5,
      key: (req) => `${ip(req)}:${emailKey(req.valid.body.email)}`,
    }),
    forgotIp: limiter({ name: 'forgot-ip', windowMs: HOUR, limit: 10, key: ip }),
    forgotEmail: limiter({
      name: 'forgot-email',
      windowMs: HOUR,
      limit: 3,
      key: (req) => emailKey(req.valid.body.email),
    }),
    resendUser: limiter({
      name: 'resend-user',
      windowMs: HOUR,
      limit: 3,
      key: (req) => req.user.id,
    }),
    // Public profile pages (P4-8). Read-only, so it fails OPEN if Redis is down.
    publicProfileIp: limiter({
      name: 'public-profile-ip',
      windowMs: MINUTE,
      limit: 60,
      key: ip,
      failClosed: false,
    }),
    // Phase 5: creating an organization and resubmitting it for review share one budget.
    orgSubmitUser: limiter({
      name: 'org-submit-user',
      windowMs: HOUR,
      limit: 5,
      key: (req) => req.user.id,
    }),
    // Invitations send email to addresses the owner chooses: capped per organization.
    // Runs after the membership check, so the key can't be chosen by the caller.
    orgInvite: limiter({
      name: 'org-invite',
      windowMs: 24 * HOUR,
      limit: 20,
      key: (req) => String(req.membership.orgId),
    }),
    invitePreviewIp: limiter({
      name: 'invite-preview-ip',
      windowMs: 15 * MINUTE,
      limit: 30,
      key: ip,
    }),
    inviteAcceptUser: limiter({
      name: 'invite-accept-user',
      windowMs: 15 * MINUTE,
      limit: 10,
      key: (req) => req.user.id,
    }),
    // Phase 6: reading challenges. Read-only, so it fails OPEN if Redis is down.
    challengeReadUser: limiter({
      name: 'challenge-read-user',
      windowMs: MINUTE,
      limit: 120,
      key: (req) => req.user.id,
      failClosed: false,
    }),
    // Phase 7: submitting and retrying share these two; both fail closed (S6).
    submitMinute: limiter({
      name: 'submit-minute',
      windowMs: MINUTE,
      limit: SUBMISSION_LIMITS.PER_MINUTE,
      key: (req) => req.user.id,
    }),
    submitDay: limiter({
      name: 'submit-day',
      windowMs: DAY,
      limit: SUBMISSION_LIMITS.PER_DAY,
      key: (req) => req.user.id,
    }),
    // Reading submissions, including status polling. Fails OPEN if Redis is down.
    submissionReadUser: limiter({
      name: 'submission-read-user',
      windowMs: MINUTE,
      limit: 240,
      key: (req) => req.user.id,
      failClosed: false,
    }),
    // Phase 9: reading evidence. Read-only, so it fails OPEN if Redis is down.
    evidenceReadUser: limiter({
      name: 'evidence-read-user',
      windowMs: MINUTE,
      limit: 120,
      key: (req) => req.user.id,
      failClosed: false,
    }),
    candidateReadUser: limiter({
      name: 'candidate-read-user',
      windowMs: MINUTE,
      limit: 120,
      key: (req) => req.user.id,
      failClosed: false,
    }),
    // Phase 12: shortlist and note changes; fails closed like other writes.
    shortlistWriteUser: limiter({
      name: 'shortlist-write-user',
      windowMs: MINUTE,
      limit: 60,
      key: (req) => req.user.id,
    }),
    // Phase 13: account changes and rebuild requests by an administrator.
    adminWriteUser: limiter({
      name: 'admin-write-user',
      windowMs: MINUTE,
      limit: ADMIN_LIMITS.WRITES_PER_MINUTE,
      key: (req) => req.user.id,
    }),
    // Phase 14: reading skill guidance. Calls no provider, so it fails OPEN.
    insightReadUser: limiter({
      name: 'insight-read-user',
      windowMs: MINUTE,
      limit: 120,
      key: (req) => req.user.id,
      failClosed: false,
    }),
    insightHour: limiter({
      name: 'insight-hour',
      windowMs: HOUR,
      limit: INSIGHT_LIMITS.PER_HOUR,
      key: (req) => req.user.id,
    }),
    insightDay: limiter({
      name: 'insight-day',
      windowMs: DAY,
      limit: INSIGHT_LIMITS.PER_DAY,
      key: (req) => req.user.id,
    }),
    sensitiveUser: limiter({
      name: 'sensitive-user',
      windowMs: 15 * MINUTE,
      limit: 5,
      key: (req) => req.user.id,
    }),
  };
}
