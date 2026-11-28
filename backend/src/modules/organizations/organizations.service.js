import { randomBytes } from 'node:crypto';
import { Organization, OrganizationMember } from '@proofwork/shared/models';
import { AUDIT_ACTIONS, ORG_ROLES, ORG_STATUS, ROLES } from '@proofwork/shared/constants';
import { slugify } from '@proofwork/shared/text';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import { assertOrgMember, organizationNotFound } from '../../lib/policies.js';
import { withTransaction } from '../../lib/transaction.js';
import { guardActiveUser } from '../../lib/userGuard.js';
import { guardOrg, recordOrgAudit } from './orgGuard.js';
import { toMembershipView } from './organizations.serializers.js';

const SLUG_ATTEMPTS = 5;
const SLUG_BASE_MAX = 80;

/** Name and website are what an admin reviews, so they lock on approval (P5-4). */
const IDENTITY_FIELDS = ['name', 'website'];
const IDENTITY_EDITABLE = new Set([ORG_STATUS.PENDING, ORG_STATUS.REJECTED]);

const alreadyMember = () =>
  new AppError('ALREADY_MEMBER', 409, 'You already belong to an organization.');
const fieldsLocked = (message) => new AppError('ORG_FIELDS_LOCKED', 409, message);

function slugBase(name) {
  // A name with no Latin letters or digits produces an empty slug.
  return slugify(name).slice(0, SLUG_BASE_MAX).replace(/-+$/, '') || 'organization';
}

export function createOrganizationsService({ clock = systemClock } = {}) {
  const employer = (userId) => ({ id: userId, role: ROLES.EMPLOYER });

  /** Lock the organization and confirm the caller still owns it. */
  async function lockAsOwner(userId, orgId, session) {
    const org = await guardOrg(orgId, session);
    if (!org) throw organizationNotFound();
    await assertOrgMember(userId, orgId, { roles: [ORG_ROLES.OWNER], session });
    return org;
  }

  return {
    /** The caller's organization and role, or null. */
    async getMine(userId) {
      const membership = await OrganizationMember.findOne({ userId }).lean();
      if (!membership) return null;
      const org = await Organization.findById(membership.orgId).lean();
      return org ? toMembershipView(org, membership.role) : null;
    },

    /** The organization and its first OWNER are written together or not at all. */
    async create(userId, input) {
      const base = slugBase(input.name);
      for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt += 1) {
        const slug = attempt === 0 ? base : `${base}-${randomBytes(3).toString('hex')}`;
        try {
          return await withTransaction(async (session) => {
            await guardActiveUser(userId, session);
            if (await OrganizationMember.exists({ userId }).session(session)) {
              throw alreadyMember();
            }
            const now = clock.now();
            const [org] = await Organization.create(
              [
                {
                  name: input.name,
                  website: input.website ?? null,
                  description: input.description ?? null,
                  slug,
                  createdBy: userId,
                  submittedAt: now,
                },
              ],
              { session },
            );
            await OrganizationMember.create([{ orgId: org._id, userId, role: ORG_ROLES.OWNER }], {
              session,
            });
            await recordOrgAudit(session, {
              action: AUDIT_ACTIONS.ORG_CREATED,
              orgId: org._id,
              actor: employer(userId),
              at: now,
            });
            return toMembershipView(org.toObject(), ORG_ROLES.OWNER);
          });
        } catch (err) {
          if (err?.code !== 11000) throw err;
          if (err.keyPattern?.userId) throw alreadyMember();
          if (!err.keyPattern?.slug) throw err;
          // Slug taken: try again with a random suffix.
        }
      }
      throw new AppError('CONFLICT', 409, 'Could not create the organization. Please try again.');
    },

    /**
     * Owner edits. What may change depends on the status (P5-4, P5-10): name and
     * website until approval, the description until suspension. Sending a locked
     * field with its current value is not a change.
     */
    async update(userId, orgId, input) {
      const org = await withTransaction(async (session) => {
        const current = await lockAsOwner(userId, orgId, session);
        if (current.status === ORG_STATUS.SUSPENDED) {
          throw fieldsLocked('A suspended organization can’t be edited.');
        }
        const identityChanges = IDENTITY_FIELDS.filter(
          (field) => input[field] !== undefined && input[field] !== (current[field] ?? null),
        );
        if (identityChanges.length && !IDENTITY_EDITABLE.has(current.status)) {
          throw fieldsLocked(
            'The name and website are locked after approval. Only the description can change.',
          );
        }

        const $set = {};
        for (const field of identityChanges) $set[field] = input[field];
        if (input.description !== undefined) $set.description = input.description;
        if (Object.keys($set).length === 0) return current;

        return Organization.findOneAndUpdate(
          { _id: orgId },
          // A new name or website is a new thing to review.
          { $set, ...(identityChanges.length && { $inc: { revision: 1 } }) },
          { session, returnDocument: 'after', runValidators: true },
        ).lean();
      });
      return toMembershipView(org, ORG_ROLES.OWNER);
    },

    /** REJECTED → PENDING (P5-1). The history stays in the audit log. */
    async resubmit(userId, orgId) {
      const org = await withTransaction(async (session) => {
        const current = await lockAsOwner(userId, orgId, session);
        if (current.status !== ORG_STATUS.REJECTED) {
          throw new AppError(
            'CONFLICT',
            409,
            'Only a rejected organization can be sent for review again.',
          );
        }
        const now = clock.now();
        const updated = await Organization.findOneAndUpdate(
          { _id: orgId },
          {
            $set: {
              status: ORG_STATUS.PENDING,
              submittedAt: now,
              reviewedBy: null,
              reviewedAt: null,
              reviewNote: null,
            },
            $inc: { revision: 1 },
          },
          { session, returnDocument: 'after' },
        ).lean();
        await recordOrgAudit(session, {
          action: AUDIT_ACTIONS.ORG_RESUBMITTED,
          orgId,
          actor: employer(userId),
          at: now,
        });
        return updated;
      });
      return toMembershipView(org, ORG_ROLES.OWNER);
    },
  };
}
