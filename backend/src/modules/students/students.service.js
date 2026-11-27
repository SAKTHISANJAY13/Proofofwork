import { Skill, StudentProfile, StudentSkill, User } from '@proofwork/shared/models';
import {
  EVIDENCE_STATUS,
  PROFILE_LIMITS,
  ROLES,
  SKILL_CATEGORIES,
  SKILL_STATUS,
  USER_STATUS,
} from '@proofwork/shared/constants';
import { toSkillView } from '../skills/skills.serializers.js';
import { AppError } from '../../lib/AppError.js';
import { withTransaction } from '../../lib/transaction.js';
import { systemClock } from '../../lib/clock.js';
import { toOwnProfileView, toPublicProfileView } from './students.serializers.js';
import { hashPublicToken, issuePublicLinkToken, PUBLIC_TOKEN_PATTERN } from './publicLink.js';

function toClaimView(claim, skill) {
  return {
    skill: toSkillView(skill),
    evidenceStatus: EVIDENCE_STATUS.CLAIMED,
    claimedAt: claim.createdAt,
  };
}

// The only profile fields PATCH may write, mapped explicitly (no mass assignment).
const PROFILE_FIELDS = ['headline', 'bio', 'location', 'education', 'links'];

const unauthenticated = () => new AppError('UNAUTHENTICATED', 401, 'Authentication required');
const skillInactive = () =>
  new AppError('SKILL_INACTIVE', 409, 'This skill is no longer available to claim.');
const claimLimit = () =>
  new AppError(
    'CLAIM_LIMIT',
    409,
    `You can claim up to ${PROFILE_LIMITS.MAX_CLAIMED_SKILLS} skills. Remove one to add another.`,
  );

/**
 * Concurrency guard, called FIRST inside every transaction that creates or overwrites
 * a student's data (removals don't need it: they can't create anything). It writes to
 * the user's own document, so it write-conflicts with
 * an account deletion running at the same time (which deletes that document):
 * MongoDB makes one of the two transactions retry, and the retry sees the other's
 * committed result. If the account is gone (or suspended), nothing is written.
 */
async function guardActiveUser(userId, session) {
  const { matchedCount } = await User.updateOne(
    { _id: userId, status: USER_STATUS.ACTIVE },
    { $inc: { dataVersion: 1 } },
    { session },
  );
  if (matchedCount === 0) throw unauthenticated();
}

/**
 * Concurrency guard against retirement, called inside the claim transaction. Reading
 * the skill isn't enough: a transaction reads a snapshot, so a retirement committing
 * meanwhile would go unnoticed. Writing to the skill document forces an order:
 * - retirement commits first → this write conflicts, the transaction is retried, the
 *   retry no longer matches an ACTIVE skill, and the claim is refused;
 * - this write happens first → the retirement waits until the claim has committed.
 * Call it LAST, so a skill that many students are claiming is held as briefly as
 * possible.
 */
async function guardActiveSkill(skillId, session) {
  const { matchedCount } = await Skill.updateOne(
    { _id: skillId, status: SKILL_STATUS.ACTIVE },
    { $inc: { claimVersion: 1 } },
    { session, timestamps: false }, // claiming a skill doesn't edit it
  );
  if (matchedCount === 0) throw skillInactive();
}

/** Make sure the profile document exists (claims and links hang off it). */
function ensureProfile(userId, session) {
  return StudentProfile.updateOne(
    { userId },
    { $setOnInsert: { userId } },
    { upsert: true, session },
  );
}

export function createStudentsService({ clock = systemClock } = {}) {
  async function loadView(userId) {
    const [user, profile, claimsCount] = await Promise.all([
      User.findById(userId).select('fullName email emailVerifiedAt').lean(),
      StudentProfile.findOne({ userId }).lean(),
      StudentSkill.countDocuments({ studentId: userId }),
    ]);
    if (!user) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
    return toOwnProfileView({ user, profile, claimsCount });
  }

  async function applyUpdate(userId, input) {
    await withTransaction(async (session) => {
      await guardActiveUser(userId, session);
      if (input.fullName !== undefined) {
        // users.fullName is the single source of truth for the name.
        await User.updateOne({ _id: userId }, { $set: { fullName: input.fullName } }, { session });
      }
      const touchesProfile = PROFILE_FIELDS.some((f) => input[f] !== undefined);
      if (!touchesProfile) return;

      const profile =
        (await StudentProfile.findOne({ userId }).session(session)) ??
        new StudentProfile({ userId });
      for (const field of PROFILE_FIELDS) {
        if (input[field] !== undefined) profile.set(field, input[field]);
      }
      await profile.save({ session });
    });
  }

  async function requireVerifiedEmail(userId) {
    const user = await User.findById(userId).select('emailVerifiedAt').lean();
    if (!user?.emailVerifiedAt) {
      throw new AppError(
        'EMAIL_NOT_VERIFIED',
        403,
        'Verify your email address before sharing your profile.',
      );
    }
  }

  const publicNotFound = () => new AppError('NOT_FOUND', 404, 'This profile is not available.');

  return {
    /** Own profile. Reading never creates a profile document. */
    getOwnProfile: loadView,

    /** Create on first save, update afterwards. Returns the updated own view. */
    async updateOwnProfile(userId, input) {
      try {
        await applyUpdate(userId, input);
      } catch (err) {
        // Two first-saves racing: the loser hits the unique userId index; retry once as an update.
        if (err?.code !== 11000) throw err;
        await applyUpdate(userId, input);
      }
      return loadView(userId);
    },

    /**
     * Discoverability (P1, P4-7): opt-in, needs a verified email to turn ON; turning
     * it off is always allowed. Search visibility itself arrives in Phase 11 (the
     * search-index entry will be removed here, synchronously, when it exists).
     */
    async setDiscoverable(userId, discoverable) {
      if (discoverable) await requireVerifiedEmail(userId);
      await withTransaction(async (session) => {
        await guardActiveUser(userId, session);
        await StudentProfile.updateOne(
          { userId },
          { $set: { 'visibility.discoverable': discoverable }, $setOnInsert: { userId } },
          { upsert: discoverable, session }, // turning off never needs to create a profile
        );
      });
      return loadView(userId);
    },

    /** Create or regenerate the public link. The raw token is returned ONCE and never stored. */
    async createPublicLink(userId) {
      await requireVerifiedEmail(userId);
      const { tokenHash, urlPath } = issuePublicLinkToken();
      const createdAt = clock.now();
      await withTransaction(async (session) => {
        await guardActiveUser(userId, session);
        await StudentProfile.updateOne(
          { userId },
          { $set: { publicLink: { tokenHash, createdAt } }, $setOnInsert: { userId } },
          { upsert: true, session },
        );
      });
      return { urlPath, createdAt };
    },

    /** Revoke: the stored hash is deleted, so the old link can never work again. */
    async revokePublicLink(userId) {
      await StudentProfile.updateOne({ userId }, { $set: { publicLink: null } });
    },

    /**
     * Claimed skills, ordered by category (display order) then name. Claims of
     * skills retired later stay listed (active: false) and can be removed (P4-3).
     * evidenceStatus is always CLAIMED until the evidence engine exists (Phase 9).
     */
    async listClaims(userId) {
      const claims = await StudentSkill.find({ studentId: userId }).lean();
      const skills = await Skill.find({ _id: { $in: claims.map((c) => c.skillId) } }).lean();
      const byId = new Map(skills.map((s) => [String(s._id), s]));
      const order = (s) => SKILL_CATEGORIES.indexOf(s.category);
      return claims
        .map((c) => ({ claim: c, skill: byId.get(String(c.skillId)) }))
        .filter(({ skill }) => skill) // defensive: skills are never deleted
        .sort(
          (a, b) =>
            order(a.skill) - order(b.skill) || a.skill.nameKey.localeCompare(b.skill.nameKey),
        )
        .map(({ claim, skill }) => toClaimView(claim, skill));
    },

    async claimSkill(userId, skillId) {
      const skill = await Skill.findById(skillId).lean();
      if (!skill) throw new AppError('NOT_FOUND', 404, 'Skill not found.');
      // A quick refusal. It can be out of date a moment later, so the transaction
      // checks again with guardActiveSkill.
      if (skill.status !== SKILL_STATUS.ACTIVE) throw skillInactive();
      try {
        // One transaction: the counter increment and the claim insert commit together
        // or not at all. Concurrent claims write-conflict on the profile document, and
        // MongoDB retries the loser, which then re-checks the limit against the
        // committed count. So the 30-claim limit holds under any concurrency.
        const claim = await withTransaction(async (session) => {
          await guardActiveUser(userId, session);
          await ensureProfile(userId, session);
          const { modifiedCount } = await StudentProfile.updateOne(
            { userId, claimedSkillsCount: { $lt: PROFILE_LIMITS.MAX_CLAIMED_SKILLS } },
            { $inc: { claimedSkillsCount: 1 } },
            { session },
          );
          if (modifiedCount !== 1) throw claimLimit(); // aborts: nothing is written
          // A duplicate fails on the unique index → the whole transaction (including
          // the increment above) rolls back.
          const [doc] = await StudentSkill.create([{ studentId: userId, skillId: skill._id }], {
            session,
          });
          // Refused here (skill retired meanwhile) → the counter and insert roll back.
          await guardActiveSkill(skill._id, session);
          return doc;
        });
        return toClaimView(claim, skill);
      } catch (err) {
        if (err?.code === 11000)
          throw new AppError('ALREADY_CLAIMED', 409, 'You have already claimed this skill.');
        throw err;
      }
    },

    async unclaimSkill(userId, skillId) {
      // The delete and the decrement commit together: the counter goes down exactly
      // once per removed claim. Two concurrent removals of the same claim conflict;
      // the retried one finds nothing to delete and gets NOT_CLAIMED.
      await withTransaction(async (session) => {
        const { deletedCount } = await StudentSkill.deleteOne(
          { studentId: userId, skillId },
          { session },
        );
        if (deletedCount === 0)
          throw new AppError('NOT_CLAIMED', 404, 'You have not claimed this skill.');
        await StudentProfile.updateOne(
          { userId, claimedSkillsCount: { $gt: 0 } },
          { $inc: { claimedSkillsCount: -1 } },
          { session },
        );
      });
    },

    /**
     * Public profile by token. Every failure is the same 404: unknown or malformed
     * token, revoked link, suspended or deleted account, non-student.
     */
    async getPublicProfile(token) {
      if (!PUBLIC_TOKEN_PATTERN.test(token ?? '')) throw publicNotFound();
      const profile = await StudentProfile.findOne({
        'publicLink.tokenHash': hashPublicToken(token),
      }).lean();
      if (!profile) throw publicNotFound();
      const user = await User.findById(profile.userId).select('fullName role status').lean();
      if (!user || user.status !== USER_STATUS.ACTIVE || user.role !== ROLES.STUDENT)
        throw publicNotFound();

      const claims = await StudentSkill.find({ studentId: profile.userId }).lean();
      const skills = await Skill.find({ _id: { $in: claims.map((c) => c.skillId) } })
        .select('name category')
        .lean();
      return toPublicProfileView({ user, profile, skills });
    },
  };
}
