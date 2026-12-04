import { AuthToken, RefreshToken, Session, User } from '@proofwork/shared/models';
import {
  AUTH_LIFETIMES,
  AUTH_TOKEN_PURPOSE,
  SELF_REGISTRATION_ROLES,
  SESSION_REVOKE_REASONS,
  USER_STATUS,
} from '@proofwork/shared/constants';
import { EMAIL_TEMPLATES } from '@proofwork/shared/queues';
import { decodeKey32, hmac, randomToken, seal, sha256 } from '@proofwork/shared/crypto';
import { AppError } from '../../lib/AppError.js';
import { signAccessToken } from '../../lib/jwt.js';
import {
  burnPasswordCheck,
  hashPassword,
  needsRehash,
  verifyPassword,
} from '../../lib/passwords.js';
import { withTransaction } from '../../lib/transaction.js';
import { guardActiveUser, lockUser } from '../../lib/userGuard.js';
import { checkPassword } from './passwordPolicy/index.js';
import { toUserView } from './auth.serializers.js';

const invalidCredentials = () =>
  new AppError('INVALID_CREDENTIALS', 401, 'Email or password is incorrect');
const invalidToken = () =>
  new AppError('TOKEN_INVALID', 400, 'This link is invalid or has expired');
const invalidRefresh = () =>
  new AppError('REFRESH_INVALID', 401, 'Session expired. Please sign in again.');
const unauthenticated = () => new AppError('UNAUTHENTICATED', 401, 'Authentication required');
const suspended = () => new AppError('ACCOUNT_SUSPENDED', 403, 'This account is suspended');

/** How many times registration may find its address freed by a deletion and try again. */
const REGISTER_ATTEMPTS = 3;

/**
 * The account state that a password check was made against: still active, and the
 * password not changed since. Writes that depend on that check must still match it.
 */
const asVerified = (user) => ({
  status: USER_STATUS.ACTIVE,
  passwordChangedAt: user.passwordChangedAt ?? null,
});

const minDate = (a, b) => (a < b ? a : b);

/**
 * Authentication business logic. Route handlers only translate HTTP to these calls.
 *
 * @param {object} deps
 * @param {object} deps.env       validated environment (secrets)
 * @param {import('pino').Logger} deps.logger
 * @param {{ now: () => Date }} deps.clock
 * @param {{ enqueue: (job: object) => Promise<void> }} deps.emailQueue
 */
export function createAuthService({ env, logger, clock, emailQueue }) {
  const jobKey = decodeKey32(env.JOB_PAYLOAD_KEY);

  // ---------- helpers ----------

  function assertPasswordAcceptable(password, email) {
    const result = checkPassword(password, { email });
    if (!result.ok) throw new AppError('WEAK_PASSWORD', 400, result.reason);
  }

  /**
   * Queue an email. The token (if any) is sealed with AES-GCM so Redis never holds it
   * in plaintext. `required` emails fail the request (503) if the queue is down;
   * notices are best-effort.
   */
  async function enqueueEmail({ template, userId, token }, { required }) {
    const job = { template, userId: String(userId) };
    if (token) job.sealedToken = seal(jobKey, token);
    try {
      await emailQueue.enqueue(job);
    } catch (err) {
      logger.warn({ err: err.message, template }, 'Failed to enqueue email');
      if (required) {
        throw new AppError(
          'SERVICE_UNAVAILABLE',
          503,
          'Email delivery is temporarily unavailable. Please try again shortly.',
        );
      }
    }
  }

  /** New single-use email token; any older unused token of the same purpose is cancelled. */
  async function issueAuthToken(userId, purpose, ttlMs, dbSession) {
    const now = clock.now();
    await AuthToken.updateMany(
      { userId, purpose, usedAt: null },
      { $set: { usedAt: now } },
      { session: dbSession },
    );
    const raw = randomToken();
    await AuthToken.create(
      [{ userId, purpose, tokenHash: sha256(raw), expiresAt: new Date(now.getTime() + ttlMs) }],
      { session: dbSession },
    );
    return raw;
  }

  /** Atomically consume a single-use token. Returns the token doc, or throws TOKEN_INVALID. */
  async function consumeAuthToken(raw, purpose, dbSession) {
    const now = clock.now();
    const doc = await AuthToken.findOneAndUpdate(
      { tokenHash: sha256(raw), purpose, usedAt: null, expiresAt: { $gt: now } },
      { $set: { usedAt: now } },
      { session: dbSession, returnDocument: 'after' },
    );
    if (!doc) throw invalidToken();
    return doc;
  }

  /** Successor refresh token, derived deterministically (docs/auth-design.md, Q5). */
  function deriveSuccessor(rawToken, salt) {
    return hmac(env.TOKEN_HMAC_SECRET, 'refresh-successor', `${rawToken}:${salt}`);
  }

  function issueAccessToken(user, sessionId, now) {
    return signAccessToken(
      { userId: String(user._id), sessionId: String(sessionId), role: user.role },
      env.JWT_ACCESS_SECRET,
      now,
    );
  }

  /** Create a session (token family) and its first refresh token. */
  async function createSession(user, meta, dbSession) {
    const now = clock.now();
    const absoluteExpiresAt = new Date(now.getTime() + AUTH_LIFETIMES.SESSION_ABSOLUTE_MS);
    const [session] = await Session.create(
      [
        {
          userId: user._id,
          absoluteExpiresAt,
          userAgent: meta.userAgent?.slice(0, 256),
          ip: meta.ip?.slice(0, 64),
        },
      ],
      { session: dbSession },
    );
    const refreshToken = randomToken();
    const refreshExpiresAt = minDate(
      new Date(now.getTime() + AUTH_LIFETIMES.REFRESH_TOKEN_MS),
      absoluteExpiresAt,
    );
    await RefreshToken.create(
      [
        {
          sessionId: session._id,
          tokenHash: sha256(refreshToken),
          salt: randomToken(),
          generation: 0,
          expiresAt: refreshExpiresAt,
        },
      ],
      { session: dbSession },
    );
    return {
      sessionId: String(session._id),
      accessToken: issueAccessToken(user, session._id, now),
      refreshToken,
      refreshExpiresAt,
    };
  }

  function revokeAllSessions(userId, reason, dbSession) {
    return Session.updateMany(
      { userId, revokedAt: null },
      { $set: { revokedAt: clock.now(), revokeReason: reason } },
      { session: dbSession },
    );
  }

  /**
   * Suspend or reactivate an account (Phase 13), inside the caller's transaction. Only
   * students and employers: an administrator's account is never matched. Suspending
   * signs every device out and cancels unused password-reset links; reactivating
   * restores nothing but the ability to sign in.
   *
   * @returns {Promise<boolean>} false (and nothing written) if no such account is in `from`
   */
  async function changeAccountStatus(userId, { from, to }, dbSession) {
    const { matchedCount } = await User.updateOne(
      { _id: userId, role: { $in: SELF_REGISTRATION_ROLES }, status: from },
      // The counter conflicts with every guarded write of this account still running.
      { $set: { status: to }, $inc: { dataVersion: 1 } },
      { session: dbSession },
    );
    if (matchedCount !== 1) return false;
    if (to === USER_STATUS.SUSPENDED) {
      await revokeAllSessions(userId, SESSION_REVOKE_REASONS.SUSPENDED, dbSession);
      await AuthToken.deleteMany(
        { userId, purpose: AUTH_TOKEN_PURPOSE.RESET_PASSWORD, usedAt: null },
        { session: dbSession },
      );
    }
    return true;
  }

  /** A new account and its verification token, or an E11000 error if the address is taken. */
  function createAccount({ email, passwordHash, fullName, role }) {
    return withTransaction(async (s) => {
      const [user] = await User.create([{ email, passwordHash, fullName, role }], { session: s });
      const token = await issueAuthToken(
        user._id,
        AUTH_TOKEN_PURPOSE.VERIFY_EMAIL,
        AUTH_LIFETIMES.VERIFY_EMAIL_TOKEN_MS,
        s,
      );
      return { template: EMAIL_TEMPLATES.VERIFY_EMAIL, userId: user._id, token };
    });
  }

  /**
   * The email to send when registration finds the address taken, or null if that
   * account has just been deleted.
   */
  async function noticeForExistingAccount(email) {
    const existing = await User.findOne({ email }).select('emailVerifiedAt').lean();
    if (!existing) return null;
    if (existing.emailVerifiedAt) {
      return { template: EMAIL_TEMPLATES.ACCOUNT_EXISTS, userId: existing._id };
    }
    return withTransaction(async (s) => {
      if (!(await lockUser(existing._id, s))) return null;
      const token = await issueAuthToken(
        existing._id,
        AUTH_TOKEN_PURPOSE.VERIFY_EMAIL,
        AUTH_LIFETIMES.VERIFY_EMAIL_TOKEN_MS,
        s,
      );
      return { template: EMAIL_TEMPLATES.VERIFY_EMAIL, userId: existing._id, token };
    });
  }

  /**
   * Why a write that followed a password check no longer applies: the account was
   * deleted (`gone`), suspended, or its password changed meanwhile.
   */
  async function refusalAfterPasswordCheck(userId, gone) {
    const current = await User.findById(userId).select('status').lean();
    if (!current) return gone();
    return current.status === USER_STATUS.ACTIVE ? invalidCredentials() : suspended();
  }

  // ---------- public API ----------

  return {
    createSession,
    revokeAllSessions,
    changeAccountStatus,

    /**
     * Q1: identical outcome for new and existing emails. The password is always hashed
     * (similar timing); no cookies are set; the email itself tells the owner what's next.
     */
    async register({ email, password, fullName, role }) {
      assertPasswordAcceptable(password, email);
      const passwordHash = await hashPassword(password);

      let job;
      let taken;
      for (let attempt = 0; !job && attempt < REGISTER_ATTEMPTS; attempt += 1) {
        try {
          job = await createAccount({ email, passwordHash, fullName, role });
        } catch (err) {
          if (err?.code !== 11000) throw err;
          taken = err;
          // null: the account holding the address was deleted just now, so try again.
          job = await noticeForExistingAccount(email);
        }
      }
      if (!job) throw taken;
      await enqueueEmail(job, { required: true });
    },

    async verifyEmail({ token }) {
      await withTransaction(async (s) => {
        const doc = await consumeAuthToken(token, AUTH_TOKEN_PURPOSE.VERIFY_EMAIL, s);
        await User.updateOne(
          { _id: doc.userId, emailVerifiedAt: null },
          { $set: { emailVerifiedAt: clock.now() } },
          { session: s },
        );
      });
    },

    async resendVerification(userId) {
      const user = await User.findById(userId).select('emailVerifiedAt').lean();
      if (!user) throw unauthenticated();
      if (user.emailVerifiedAt)
        throw new AppError('ALREADY_VERIFIED', 409, 'Email is already verified');
      const token = await withTransaction(async (s) => {
        await guardActiveUser(user._id, s);
        return issueAuthToken(
          user._id,
          AUTH_TOKEN_PURPOSE.VERIFY_EMAIL,
          AUTH_LIFETIMES.VERIFY_EMAIL_TOKEN_MS,
          s,
        );
      });
      await enqueueEmail(
        { template: EMAIL_TEMPLATES.VERIFY_EMAIL, userId, token },
        { required: true },
      );
    },

    async login({ email, password }, meta) {
      const user = await User.findOne({ email }).select('+passwordHash').lean();
      if (!user) {
        await burnPasswordCheck(password);
        throw invalidCredentials();
      }
      if (!(await verifyPassword(user.passwordHash, password))) throw invalidCredentials();
      if (user.status !== USER_STATUS.ACTIVE) throw suspended();

      const update = { lastLoginAt: clock.now() };
      if (needsRehash(user.passwordHash)) update.passwordHash = await hashPassword(password);

      // The session is created only if the account is still as it was when the
      // password was checked, so none can outlive a deletion or a password change.
      const issued = await withTransaction(async (s) => {
        const unchanged = await lockUser(user._id, s, { match: asVerified(user), set: update });
        return unchanged ? createSession(user, meta, s) : null;
      });
      if (!issued) throw await refusalAfterPasswordCheck(user._id, invalidCredentials);
      return { user: toUserView(user), ...issued };
    },

    /**
     * Refresh with atomic rotation (Q5). See docs/auth-design.md for the full algorithm.
     * Duplicate requests within the 10 s grace window receive the SAME successor token;
     * reuse after that revokes the whole session.
     */
    async refresh(rawToken) {
      if (typeof rawToken !== 'string' || rawToken.length < 20 || rawToken.length > 128) {
        throw invalidRefresh();
      }
      const now = clock.now();
      const tokenHash = sha256(rawToken);
      const token = await RefreshToken.findOne({ tokenHash }).lean();
      if (!token) throw invalidRefresh(); // unknown: can't be tied to a session, nothing to revoke

      const session = await Session.findById(token.sessionId).lean();
      if (!session || session.revokedAt || session.absoluteExpiresAt <= now) throw invalidRefresh();
      const user = await User.findById(session.userId).select('role status').lean();
      if (!user || user.status !== USER_STATUS.ACTIVE) throw invalidRefresh();
      if (token.expiresAt <= now) throw invalidRefresh(); // idle > 7 days

      const successor = deriveSuccessor(rawToken, token.salt);
      const successorHash = sha256(successor);
      const successorExpiresAt = minDate(
        new Date(now.getTime() + AUTH_LIFETIMES.REFRESH_TOKEN_MS),
        session.absoluteExpiresAt,
      );

      // Claim: only one request can flip rotatedAt from null. Transactions serialize
      // concurrent claims (write conflict → retry → the loser sees rotatedAt set).
      const claimed = await withTransaction(async (s) => {
        const res = await RefreshToken.updateOne(
          { _id: token._id, rotatedAt: null },
          { $set: { rotatedAt: now, replacedByHash: successorHash } },
          { session: s },
        );
        if (res.modifiedCount !== 1) return false;
        await RefreshToken.create(
          [
            {
              sessionId: session._id,
              tokenHash: successorHash,
              salt: randomToken(),
              generation: token.generation + 1,
              expiresAt: successorExpiresAt,
            },
          ],
          { session: s },
        );
        await Session.updateOne(
          { _id: session._id },
          { $set: { lastRefreshedAt: now } },
          { session: s },
        );
        return true;
      });

      if (claimed) {
        return {
          accessToken: issueAccessToken(user, session._id, now),
          refreshToken: successor,
          refreshExpiresAt: successorExpiresAt,
        };
      }

      // Already rotated: legitimate duplicate (grace) or reuse?
      const current = await RefreshToken.findById(token._id).lean();
      // Deleted meanwhile (account deletion): gone, not reused.
      if (!current) throw invalidRefresh();
      const withinGrace =
        current?.rotatedAt &&
        now.getTime() - current.rotatedAt.getTime() <= AUTH_LIFETIMES.REFRESH_GRACE_MS;
      if (withinGrace && current.replacedByHash === successorHash) {
        const [next, liveSession] = await Promise.all([
          RefreshToken.findOne({ tokenHash: successorHash }).lean(),
          Session.findById(session._id).select('revokedAt').lean(),
        ]);
        if (next && !next.rotatedAt && liveSession && !liveSession.revokedAt) {
          return {
            accessToken: issueAccessToken(user, session._id, now),
            refreshToken: successor, // the same successor, never a new one
            refreshExpiresAt: next.expiresAt,
          };
        }
      }

      await Session.updateOne(
        { _id: session._id, revokedAt: null },
        { $set: { revokedAt: now, revokeReason: SESSION_REVOKE_REASONS.REFRESH_REUSE } },
      );
      logger.warn(
        {
          event: 'refresh_token_reuse',
          sessionId: String(session._id),
          userId: String(session.userId),
        },
        'Refresh token reuse detected; session revoked',
      );
      throw invalidRefresh();
    },

    /** Revoke the caller's session if one can be identified. Always succeeds. */
    async logout({ sessionId, refreshToken }) {
      let id = sessionId;
      if (!id && typeof refreshToken === 'string' && refreshToken.length <= 128) {
        const token = await RefreshToken.findOne({ tokenHash: sha256(refreshToken) })
          .select('sessionId')
          .lean();
        id = token?.sessionId;
      }
      if (!id) return;
      await Session.updateOne(
        { _id: id, revokedAt: null },
        { $set: { revokedAt: clock.now(), revokeReason: SESSION_REVOKE_REASONS.LOGOUT } },
      ).catch(() => {}); // malformed id: nothing to revoke
    },

    async me(userId) {
      const user = await User.findById(userId).lean();
      if (!user) throw unauthenticated();
      return { user: toUserView(user), profile: null, org: null };
    },

    /** Always succeeds from the caller's point of view (no account enumeration). */
    async forgotPassword({ email }) {
      const user = await User.findOne({ email }).select('status').lean();
      if (!user || user.status !== USER_STATUS.ACTIVE) return;
      const token = await withTransaction(async (s) => {
        // Deleted or suspended meanwhile: nothing to send, and the same answer.
        const live = await lockUser(user._id, s, { match: { status: USER_STATUS.ACTIVE } });
        return live
          ? issueAuthToken(
              user._id,
              AUTH_TOKEN_PURPOSE.RESET_PASSWORD,
              AUTH_LIFETIMES.RESET_PASSWORD_TOKEN_MS,
              s,
            )
          : null;
      });
      if (!token) return;
      // Not `required`: a 503 only for registered emails would reveal they exist.
      await enqueueEmail(
        { template: EMAIL_TEMPLATES.RESET_PASSWORD, userId: user._id, token },
        { required: false },
      );
    },

    /**
     * Reset via email link (decision A: no automatic login). Proves inbox ownership,
     * so it also verifies the email. All sessions are revoked.
     */
    async resetPassword({ token, newPassword }) {
      const now = clock.now();
      const pending = await AuthToken.findOne({
        tokenHash: sha256(token),
        purpose: AUTH_TOKEN_PURPOSE.RESET_PASSWORD,
        usedAt: null,
        expiresAt: { $gt: now },
      }).lean();
      if (!pending) throw invalidToken();
      const user = await User.findById(pending.userId).select('email emailVerifiedAt').lean();
      if (!user) throw invalidToken();
      assertPasswordAcceptable(newPassword, user.email);
      const passwordHash = await hashPassword(newPassword);

      await withTransaction(async (s) => {
        await consumeAuthToken(token, AUTH_TOKEN_PURPOSE.RESET_PASSWORD, s);
        await User.updateOne(
          { _id: user._id },
          {
            $set: {
              passwordHash,
              passwordChangedAt: now,
              emailVerifiedAt: user.emailVerifiedAt ?? now,
            },
          },
          { session: s },
        );
        await AuthToken.updateMany(
          { userId: user._id, purpose: AUTH_TOKEN_PURPOSE.RESET_PASSWORD, usedAt: null },
          { $set: { usedAt: now } },
          { session: s },
        );
        await revokeAllSessions(user._id, SESSION_REVOKE_REASONS.PASSWORD_RESET, s);
      });
      await enqueueEmail(
        { template: EMAIL_TEMPLATES.PASSWORD_CHANGED, userId: user._id },
        { required: false },
      );
    },

    /**
     * Q3: requires the current password; revokes EVERY session (including this one)
     * and issues a fresh session to this device.
     */
    async changePassword(userId, { currentPassword, newPassword }, meta) {
      const user = await User.findById(userId).select('+passwordHash').lean();
      if (!user || !(await verifyPassword(user.passwordHash, currentPassword))) {
        throw invalidCredentials();
      }
      assertPasswordAcceptable(newPassword, user.email);
      const passwordHash = await hashPassword(newPassword);
      const now = clock.now();

      const issued = await withTransaction(async (s) => {
        const unchanged = await lockUser(user._id, s, {
          match: asVerified(user),
          set: { passwordHash, passwordChangedAt: now },
        });
        if (!unchanged) return null;
        await revokeAllSessions(user._id, SESSION_REVOKE_REASONS.PASSWORD_CHANGED, s);
        return createSession(user, meta, s);
      });
      if (!issued) throw await refusalAfterPasswordCheck(user._id, unauthenticated);
      await enqueueEmail(
        { template: EMAIL_TEMPLATES.PASSWORD_CHANGED, userId: user._id },
        { required: false },
      );
      return { user: toUserView(user), ...issued };
    },
  };
}
