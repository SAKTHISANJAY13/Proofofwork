import {
  AuditLog,
  AuthToken,
  RefreshToken,
  Session,
  StudentProfile,
  StudentSkill,
  User,
} from '@proofwork/shared/models';
import { AUDIT_ACTIONS, ROLES, SESSION_REVOKE_REASONS } from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import { verifyPassword } from '../../lib/passwords.js';
import { withTransaction } from '../../lib/transaction.js';

/**
 * Ordered deletion steps (R5: hard delete, no placeholder records).
 *
 * EXTENSION POINT: every later module that stores personal data adds a step here,
 * plus its collection to the "no leftovers" test (accountDeletion.test.js). Steps run
 * inside one transaction, so a failure deletes nothing. Order matters: dependents
 * first, the user document last.
 *
 * @type {Array<{ name: string, run: (ctx: { userId: import('mongoose').Types.ObjectId, session: import('mongoose').ClientSession }) => Promise<unknown> }>}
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
  // Phase 4: claims and profile (incl. the public-link token hash).
  {
    name: 'studentSkills',
    run: ({ userId, session }) => StudentSkill.deleteMany({ studentId: userId }, { session }),
  },
  {
    name: 'studentProfiles',
    run: ({ userId, session }) => StudentProfile.deleteMany({ userId }, { session }),
  },
  { name: 'user', run: ({ userId, session }) => User.deleteOne({ _id: userId }, { session }) },
]);

export function createAccountDeletionService({ clock, steps = ACCOUNT_DELETION_STEPS }) {
  return {
    /**
     * Q6: re-authentication with the password, then:
     *   1. revoke every session and COMMIT that first, so all devices are signed out
     *      even if a later step fails;
     *   2. run all deletion steps in one transaction;
     *   3. record an audit entry with no user id or email.
     */
    async deleteAccount(userId, { password }) {
      const user = await User.findById(userId).select('+passwordHash role').lean();
      if (!user) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
      if (user.role === ROLES.ADMIN) {
        throw new AppError('FORBIDDEN', 403, 'Admin accounts cannot be deleted through the API');
      }
      if (!(await verifyPassword(user.passwordHash, password))) {
        throw new AppError('INVALID_CREDENTIALS', 401, 'Password is incorrect');
      }

      const now = clock.now();
      await Session.updateMany(
        { userId: user._id, revokedAt: null },
        { $set: { revokedAt: now, revokeReason: SESSION_REVOKE_REASONS.ACCOUNT_DELETED } },
      );

      await withTransaction(async (session) => {
        for (const step of steps) await step.run({ userId: user._id, session });
        await AuditLog.create(
          [{ action: AUDIT_ACTIONS.ACCOUNT_DELETED, role: user.role, at: now }],
          { session },
        );
      });
    },
  };
}
