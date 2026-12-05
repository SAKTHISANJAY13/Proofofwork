import {
  AuditLog,
  AuthToken,
  RefreshToken,
  Session,
  SkillInsight,
  StudentProfile,
  StudentSkill,
  User,
} from '@proofwork/shared/models';
import {
  AUDIT_ACTIONS,
  AUDIT_TARGET_TYPES,
  ROLES,
  SESSION_REVOKE_REASONS,
} from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import { verifyPassword } from '../../lib/passwords.js';
import { withTransaction } from '../../lib/transaction.js';
import { lockUser } from '../../lib/userGuard.js';
import {
  assertCanDeleteAccount,
  removeMembership,
  removeReferences,
} from '../organizations/organizations.deletion.js';
import { removeEvaluations, removeSubmissions } from '../submissions/submissions.deletion.js';
import {
  removeEvidenceState,
  removeRebuildCursor,
  removeSkillEvidence,
} from '../evidence/evidence.deletion.js';
import {
  clearShortlistReferences,
  removeShortlistingOf,
} from '../candidates/shortlist.deletion.js';

/**
 * @typedef {object} DeletionContext
 * @property {import('mongoose').Types.ObjectId} userId
 * @property {string} email
 * @property {string} role
 * @property {Date} now
 * @property {Date | null} passwordChangedAt as it was when the password was verified
 * @property {import('mongoose').ClientSession} session
 */

/** The answer when there is no account to act on. */
const accountUnavailable = () => new AppError('UNAUTHENTICATED', 401, 'Authentication required');

/**
 * Called when the account no longer matches what this deletion verified. Always throws,
 * so the surrounding transaction rolls back:
 *   - the account is still there: its password was changed or reset since (R7), so the
 *     new one must be confirmed. `details.reason` lets the client say so, rather than
 *     calling the password incorrect;
 *   - it is gone: another deletion of it committed first. Only one may succeed, and
 *     only that one is audited.
 */
async function refuseDeletion(userId, session) {
  if (!(await User.exists({ _id: userId }).session(session))) throw accountUnavailable();
  throw new AppError(
    'INVALID_CREDENTIALS',
    401,
    'Your password changed while your account was being deleted. Enter your current password to try again.',
    { reason: 'PASSWORD_CHANGED' },
  );
}

/**
 * Ordered deletion steps (R5: hard delete, no placeholder records).
 *
 * EXTENSION POINT: every later module that stores personal data adds a step here,
 * plus its collection to the "no leftovers" test (accountDeletion.test.js). Steps run
 * inside one transaction, so a failure deletes nothing. Order matters: dependents
 * first, the user document last.
 *
 * A step may also have a `check`, run before anything changes, for a reason the
 * account can't be deleted yet.
 *
 * @type {Array<{
 *   name: string,
 *   check?: (ctx: { userId: import('mongoose').Types.ObjectId }) => Promise<unknown>,
 *   run: (ctx: DeletionContext) => Promise<unknown>,
 * }>}
 */
export const ACCOUNT_DELETION_STEPS = Object.freeze([
  {
    name: 'refreshTokens',
    run: async ({ userId, session }) => {
      const sessionIds = await Session.find({ userId }).distinct('_id').session(session);
      return RefreshToken.deleteMany({ sessionId: { $in: sessionIds } }, { session });
    },
  },
  { name: 'sessions', run: ({ userId, session }) => Session.deleteMany({ userId }, { session }) },
  {
    name: 'authTokens',
    run: ({ userId, session }) => AuthToken.deleteMany({ userId }, { session }),
  },
  // Phase 9: what was derived from the results.
  { name: 'skillEvidence', run: removeSkillEvidence },
  { name: 'evidenceStates', run: removeEvidenceState },
  // Phase 14: consent to AI guidance and the latest analysis.
  {
    name: 'skillInsights',
    run: ({ userId, session }) => SkillInsight.deleteMany({ studentId: userId }, { session }),
  },
  // Phase 13: a rebuild in progress may stand at this account.
  { name: 'evidenceRebuildCursor', run: removeRebuildCursor },
  // Phases 7 and 8: results first, then the submissions and their source code.
  { name: 'evaluations', run: removeEvaluations },
  { name: 'submissions', run: removeSubmissions },
  // Phase 4: claims and profile (incl. the public-link token hash).
  {
    name: 'studentSkills',
    run: ({ userId, session }) => StudentSkill.deleteMany({ studentId: userId }, { session }),
  },
  {
    name: 'studentProfiles',
    run: ({ userId, session }) => StudentProfile.deleteMany({ userId }, { session }),
  },
  // Phase 12: what organizations recorded about this person, and who they were as a
  // member of one.
  { name: 'candidateShortlisting', run: removeShortlistingOf },
  { name: 'shortlistReferences', run: clearShortlistReferences },
  // Phase 5: membership (and the organization, if they were its only member), then
  // invitations and references, then the audit trail those steps write to.
  { name: 'organizationMembership', check: assertCanDeleteAccount, run: removeMembership },
  { name: 'organizationReferences', run: removeReferences },
  {
    // Audit entries stay, without saying who. Runs after every step that writes one.
    name: 'auditReferences',
    run: async ({ userId, session }) => {
      await AuditLog.updateMany({ actorId: userId }, { $unset: { actorId: 1 } }, { session });
      await AuditLog.updateMany({ subjectId: userId }, { $unset: { subjectId: 1 } }, { session });
      // A reason written about this person (a suspension) is about them: remove it.
      await AuditLog.updateMany(
        {
          targetType: AUDIT_TARGET_TYPES.USER,
          targetId: userId,
          'details.reason': { $exists: true },
        },
        { $unset: { 'details.reason': 1 }, $set: { 'details.reasonRedacted': true } },
        { session },
      );
      await AuditLog.updateMany(
        {
          targetType: { $in: [AUDIT_TARGET_TYPES.STUDENT, AUDIT_TARGET_TYPES.USER] },
          targetId: userId,
        },
        { $unset: { targetId: 1 } },
        { session },
      );
    },
  },
  {
    // Removes the account only if it is still there with the verified password. A change,
    // reset or other deletion committing while this transaction runs conflicts with it;
    // the transaction is retried, no longer matches, and rolls every step back.
    name: 'user',
    run: async ({ userId, passwordChangedAt, session }) => {
      const { deletedCount } = await User.deleteOne(
        { _id: userId, passwordChangedAt },
        { session },
      );
      if (!deletedCount) await refuseDeletion(userId, session);
    },
  },
]);

export function createAccountDeletionService({ clock, steps = ACCOUNT_DELETION_STEPS }) {
  return {
    /**
     * Q6: re-authentication with the password, then:
     *   1. run every step's check: a refusal here changes nothing;
     *   2. revoke every session and COMMIT that first, so all devices are signed out
     *      even if a later step fails;
     *   3. run all deletion steps in one transaction;
     *   4. record an audit entry with no user id or email.
     * R7: if the password is changed or reset before 2 commits, nothing happens at all;
     * before 3 commits, nothing is deleted. Both answer INVALID_CREDENTIALS. Once 3 has
     * committed there is no account left to change.
     * Overlapping deletions: only the first to commit 3 succeeds; the others answer
     * UNAUTHENTICATED, change nothing in 3 and write no audit entry.
     */
    async deleteAccount(userId, { password }) {
      const user = await User.findById(userId)
        .select('+passwordHash role email passwordChangedAt')
        .lean();
      if (!user) throw accountUnavailable();
      if (user.role === ROLES.ADMIN) {
        throw new AppError('FORBIDDEN', 403, 'Admin accounts cannot be deleted through the API');
      }
      if (!(await verifyPassword(user.passwordHash, password))) {
        throw new AppError('INVALID_CREDENTIALS', 401, 'Password is incorrect');
      }

      for (const step of steps) await step.check?.({ userId: user._id });

      const now = clock.now();
      const passwordChangedAt = user.passwordChangedAt ?? null;

      await withTransaction(async (session) => {
        // Don't sign out the sessions of a password that has since been replaced.
        if (!(await lockUser(user._id, session, { match: { passwordChangedAt } }))) {
          await refuseDeletion(user._id, session);
        }
        await Session.updateMany(
          { userId: user._id, revokedAt: null },
          { $set: { revokedAt: now, revokeReason: SESSION_REVOKE_REASONS.ACCOUNT_DELETED } },
          { session },
        );
      });

      await withTransaction(async (session) => {
        const { _id: userId, email, role } = user;
        const context = { userId, email, role, now, passwordChangedAt, session };
        for (const step of steps) await step.run(context);
        await AuditLog.create(
          [{ action: AUDIT_ACTIONS.ACCOUNT_DELETED, role: user.role, at: now }],
          { session },
        );
      });
    },
  };
}
