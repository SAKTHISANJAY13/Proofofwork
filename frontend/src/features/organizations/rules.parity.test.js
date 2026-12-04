// @vitest-environment node
/**
 * The frontend repeats a few organization rules for quick feedback and for deciding
 * which controls to show. These tests import the server's own code and fail if the
 * two copies drift apart.
 */
import { describe, expect, it } from 'vitest';
import {
  approveSchema,
  createInviteSchema,
  createOrganizationSchema,
  inviteTokenSchema,
  rejectSchema,
} from '../../../../backend/src/modules/organizations/organizations.validators.js';
import {
  ORG_LIMITS as SHARED_LIMITS,
  ORG_ROLES,
  ORG_STATUS,
} from '../../../../packages/shared/src/constants/index.js';
import {
  toAdminOrganizationDetail,
  toInvitePreviewView,
  toInviteView,
  toMemberView,
  toOrganizationView,
} from '../../../../backend/src/modules/organizations/organizations.serializers.js';
import { ORG_STATUS_LABELS } from '../../components/orgStatus.js';
import {
  PREVIEW,
  inviteRow,
  makeOrg,
  memberOf,
  reviewOrg,
} from '../../test/organizationBackend.js';
import { INVITE_TOKEN_PATTERN } from '../invites/pendingInvite.js';
import { ROLE_LABELS, permissionsFor } from './roles.js';
import { ORG_LIMITS, createPayload, validateOrganization, validateReason } from './validation.js';
import { withScheme } from '../students/links.js';

const draft = (over) => ({ name: 'Acme', website: '', description: '', ...over });

describe('client organization rules match the server', () => {
  it('limits, statuses and roles', () => {
    for (const key of Object.keys(ORG_LIMITS)) expect(ORG_LIMITS[key]).toBe(SHARED_LIMITS[key]);
    expect(Object.keys(ORG_STATUS_LABELS)).toEqual(Object.values(ORG_STATUS));
    expect(Object.keys(ROLE_LABELS).sort()).toEqual(Object.values(ORG_ROLES).sort());
    expect(createInviteSchema.shape.role.options).toEqual(Object.values(ORG_ROLES));
  });

  it.each([
    ['name', 'A'],
    ['name', 'Ab'],
    ['name', '  A  '],
    ['name', 'a'.repeat(120)],
    ['name', 'a'.repeat(121)],
    ['description', 'a'.repeat(2000)],
    ['description', 'a'.repeat(2001)],
    ['website', 'https://acme.example'],
    ['website', 'acme.example'],
    ['website', 'http://acme.example'],
    ['website', 'https://localhost'],
    ['website', 'https://127.0.0.1'],
    ['website', 'https://intranet'],
    ['website', 'https://u:p@acme.example'],
    ['website', 'javascript:alert(1)'],
    ['website', 'https://acme .example'],
    ['website', `https://acme.example/${'a'.repeat(200)}`],
    ['website', ''],
  ])('%s %j is accepted by both or neither', (field, value) => {
    const form = draft({ [field]: value });
    const clientAccepts = !validateOrganization(form)[field];
    // What the page would send: it adds https:// to a bare address.
    const body = {
      website: () => ({ name: 'Acme', website: withScheme(value) }),
      name: () => ({ name: value }),
      description: () => createPayload(form),
    }[field]();
    expect(createOrganizationSchema.safeParse(body).success).toBe(clientAccepts);
  });

  it.each(['', '   ', 'r', 'r'.repeat(500), 'r'.repeat(501)])(
    'review reason %j is accepted by both or neither',
    (reason) => {
      expect(rejectSchema.safeParse({ revision: 1, reason }).success).toBe(!validateReason(reason));
      expect(approveSchema.safeParse({ revision: 1 }).success).toBe(true);
    },
  );

  it.each([19, 20, 43, 128, 129])('invitation tokens of %i characters', (length) => {
    const token = 'a'.repeat(length);
    expect(INVITE_TOKEN_PATTERN.test(token)).toBe(inviteTokenSchema.safeParse({ token }).success);
  });
});

/**
 * The page tests run against a fake backend. Its records must have exactly the fields
 * the real serializers produce, or those tests would prove nothing about the real API.
 */
describe('the fake organization backend matches the server’s responses', () => {
  const keys = (value) => Object.keys(value).sort();
  const user = { id: 'u', fullName: 'N', email: 'n@example.com' };

  it('organization, member, invitation and preview', () => {
    expect(keys(makeOrg())).toEqual(keys(toOrganizationView({ _id: 'o' })));
    expect(keys(memberOf(user, 'OWNER'))).toEqual(keys(toMemberView({ userId: 'u' }, user)));
    expect(keys(inviteRow('i', 'n@example.com'))).toEqual(keys(toInviteView({ _id: 'i' })));
    expect(keys(PREVIEW)).toEqual(
      keys(toInvitePreviewView({ org: {}, invite: { email: 'n@example.com' } })),
    );
  });

  it('admin review detail, owners and history', () => {
    const real = toAdminOrganizationDetail({
      org: { _id: 'o' },
      members: [{ member: { userId: 'u', role: 'OWNER' }, user }],
      history: [{ action: 'ORG_CREATED' }],
    });
    const fake = reviewOrg();
    expect(keys(fake)).toEqual(keys(real));
    expect(keys(fake.owners[0])).toEqual(keys(real.owners[0]));
    expect(keys(fake.members[0])).toEqual(keys(real.members[0]));
    expect(keys(fake.history[0])).toEqual(keys(real.history[0]));
  });
});

describe('which controls each member is offered', () => {
  const offered = (role, status) =>
    Object.entries(permissionsFor({ role, organization: { status } }))
      .filter(([, allowed]) => allowed)
      .map(([name]) => name);

  it.each([
    [
      'PENDING',
      ['owner', 'editDescription', 'editNameAndWebsite', 'removeMembers', 'manageInvites'],
    ],
    [
      'REJECTED',
      [
        'owner',
        'editDescription',
        'editNameAndWebsite',
        'resubmit',
        'removeMembers',
        'manageInvites',
      ],
    ],
    [
      'ACTIVE',
      ['owner', 'editDescription', 'removeMembers', 'changeRoles', 'invite', 'manageInvites'],
    ],
    ['SUSPENDED', ['owner', 'removeMembers', 'manageInvites']],
  ])('an owner while %s', (status, expected) => {
    expect(offered('OWNER', status)).toEqual(expected);
  });

  it.each(Object.values(ORG_STATUS))('a recruiter while %s gets no controls', (status) => {
    expect(offered('RECRUITER', status)).toEqual([]);
  });
});
