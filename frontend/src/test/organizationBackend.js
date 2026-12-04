import { baseRoutes, employer, fail, installFakeBackend, noContent, ok } from './fakeBackend.js';

export const recruiter = {
  ...employer,
  id: 'u3',
  email: 'rex@example.com',
  fullName: 'Rex Recruiter',
};
export const admin = {
  ...employer,
  id: 'u9',
  email: 'admin@example.com',
  fullName: 'Ada Admin',
  role: 'ADMIN',
};

export const makeOrg = (over = {}) => ({
  id: 'o1',
  name: 'Acme Labs',
  slug: 'acme-labs',
  website: 'https://acme.example/',
  description: 'We hire carefully.',
  status: 'ACTIVE',
  reviewNote: null,
  createdAt: '2026-11-01T10:00:00Z',
  ...over,
});

export const memberOf = (user, role) => ({
  userId: user.id,
  fullName: user.fullName,
  email: user.email,
  role,
  joinedAt: '2026-11-02T10:00:00Z',
});

export const inviteRow = (id, email, role = 'RECRUITER') => ({
  id,
  email,
  role,
  status: 'PENDING',
  expiresAt: '2026-12-05T10:00:00Z',
  createdAt: '2026-11-28T10:00:00Z',
});

export const PREVIEW = {
  organizationName: 'Acme Labs',
  role: 'RECRUITER',
  emailHint: 'g***@example.com',
  expiresAt: '2026-12-05T10:00:00Z',
};

export const signedIn = (user) => ({
  'GET /auth/me': () => ok({ user, profile: null, org: null }),
  'POST /auth/logout': () => noContent(),
});

/**
 * A small stateful fake of the employer's organization API: writes change what later
 * reads return, like the real server. It does not enforce permissions; tests script
 * refusals with `routes` or by replacing `fake.routes[...]`.
 *
 * `organization: null` means the user has none yet.
 */
export function installOrganizationBackend({
  user = employer,
  organization = makeOrg(),
  role = 'OWNER',
  members,
  invites = [],
  routes = {},
} = {}) {
  const state = {
    membership: organization ? { organization, role } : null,
    members: members ?? (organization ? [memberOf(user, role)] : []),
    invites: [...invites],
    inviteCount: 0,
  };
  const orgPath = '/organizations/o1';
  let fake;

  const update = (changes) => {
    state.membership = {
      ...state.membership,
      organization: { ...state.membership.organization, ...changes },
    };
    return ok(state.membership);
  };

  function memberRoutes(userId) {
    const path = `${orgPath}/members/${userId}`;
    fake.routes[`PATCH ${path}`] ??= ({ body }) => {
      state.members = state.members.map((m) =>
        m.userId === userId ? { ...m, role: body.role } : m,
      );
      if (userId === user.id) state.membership = { ...state.membership, role: body.role };
      return ok(state.members.find((m) => m.userId === userId));
    };
    fake.routes[`DELETE ${path}`] ??= () => {
      state.members = state.members.filter((m) => m.userId !== userId);
      if (userId === user.id) state.membership = null;
      return noContent();
    };
  }

  function inviteRoutes(inviteId) {
    fake.routes[`DELETE ${orgPath}/invites/${inviteId}`] ??= () => {
      if (!state.invites.some((i) => i.id === inviteId)) {
        return fail(404, 'NOT_FOUND', 'Invitation not found.');
      }
      state.invites = state.invites.filter((i) => i.id !== inviteId);
      return noContent();
    };
  }

  fake = installFakeBackend(
    baseRoutes({
      ...signedIn(user),
      'GET /organizations/me': () => ok(state.membership),
      'POST /organizations': ({ body }) => {
        const created = makeOrg({
          website: null,
          description: null,
          status: 'PENDING',
          ...body,
        });
        state.membership = { organization: created, role: 'OWNER' };
        state.members = [memberOf(user, 'OWNER')];
        return ok(state.membership, 201);
      },
      [`PATCH ${orgPath}`]: ({ body }) => update(body),
      [`POST ${orgPath}/resubmit`]: () => update({ status: 'PENDING', reviewNote: null }),
      [`GET ${orgPath}/members`]: () => ok(state.members),
      [`GET ${orgPath}/invites`]: () => ok(state.invites),
      [`POST ${orgPath}/invites`]: ({ body }) => {
        state.inviteCount += 1;
        const created = inviteRow(`new${state.inviteCount}`, body.email, body.role);
        state.invites = [created, ...state.invites];
        inviteRoutes(created.id);
        return ok(created, 201);
      },
    }),
  );
  for (const member of state.members) memberRoutes(member.userId);
  memberRoutes(user.id);
  for (const invite of state.invites) inviteRoutes(invite.id);
  Object.assign(fake.routes, routes);
  return Object.assign(fake, { state });
}

export const reviewOrg = (over = {}) => ({
  id: 'o1',
  name: 'Acme Labs',
  slug: 'acme-labs',
  website: 'https://acme.example/',
  status: 'PENDING',
  revision: 1,
  submittedAt: '2026-11-20T10:00:00Z',
  createdAt: '2026-11-20T10:00:00Z',
  description: 'We hire carefully.',
  reviewNote: null,
  reviewedAt: null,
  owners: [
    {
      userId: 'u2',
      fullName: 'Grace Hopper',
      email: 'grace@example.com',
      emailVerified: true,
      joinedAt: '2026-11-20T10:00:00Z',
    },
  ],
  members: [
    {
      userId: 'u2',
      fullName: 'Grace Hopper',
      email: 'grace@example.com',
      role: 'OWNER',
      accountStatus: 'ACTIVE',
    },
  ],
  history: [{ action: 'ORG_CREATED', at: '2026-11-20T10:00:00Z', reason: null }],
  ...over,
});

/** A fake of the admin review API. The list returns `pageSize` rows per page. */
export function installReviewBackend({
  organizations = [reviewOrg()],
  pageSize = 20,
  user = admin,
  routes = {},
} = {}) {
  const state = { organizations: organizations.map((org) => ({ ...org })) };
  const find = (id) => state.organizations.find((org) => org.id === id);

  const decide = (id, action, status) => (call) => {
    const org = find(id);
    Object.assign(org, {
      status,
      reviewNote: call.body?.reason ?? null,
      history: [
        ...org.history,
        { action, at: '2026-11-28T10:00:00Z', reason: call.body?.reason ?? null },
      ],
    });
    return ok(org);
  };

  const perOrg = {};
  for (const { id } of state.organizations) {
    const path = `/admin/organizations/${id}`;
    Object.assign(perOrg, {
      [`GET ${path}`]: () => ok(find(id)),
      [`POST ${path}/approve`]: decide(id, 'ORG_APPROVED', 'ACTIVE'),
      [`POST ${path}/reject`]: decide(id, 'ORG_REJECTED', 'REJECTED'),
      [`POST ${path}/suspend`]: decide(id, 'ORG_SUSPENDED', 'SUSPENDED'),
      [`POST ${path}/reactivate`]: decide(id, 'ORG_REACTIVATED', 'ACTIVE'),
    });
  }

  const fake = installFakeBackend(
    baseRoutes({
      ...signedIn(user),
      'GET /admin/organizations': ({ params }) => {
        const rows = state.organizations.filter((org) => org.status === params.status);
        const start = Number(params.cursor ?? 0);
        const next = start + pageSize < rows.length ? String(start + pageSize) : null;
        return {
          status: 200,
          data: {
            data: rows.slice(start, start + pageSize),
            meta: { nextCursor: next, limit: pageSize },
          },
        };
      },
      ...perOrg,
      ...routes,
    }),
  );
  return Object.assign(fake, { state });
}
