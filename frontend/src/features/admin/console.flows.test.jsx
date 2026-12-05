import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { NETWORK_ERROR, fail, ok } from '../../test/fakeBackend.js';
import { admin, installOrganizationBackend } from '../../test/organizationBackend.js';

afterEach(() => vi.restoreAllMocks());

const open = (path, routes) => {
  const fake = installOrganizationBackend({ user: admin, organization: null, routes });
  const app = renderApp(path);
  return { ...fake, fake, app };
};
const page =
  (items, nextCursor = null) =>
  () => ({
    status: 200,
    data: { data: items, meta: { nextCursor } },
  });

const stats = {
  users: {
    STUDENT: { ACTIVE: 3, SUSPENDED: 1 },
    EMPLOYER: { ACTIVE: 2, SUSPENDED: 0 },
    ADMIN: { ACTIVE: 1, SUSPENDED: 0 },
  },
  organizations: { PENDING: 2, ACTIVE: 1, REJECTED: 0, SUSPENDED: 0 },
  challenges: { DRAFT: 1, PUBLISHED: 4, ARCHIVED: 0 },
};
const snapshot = (over = {}) => ({
  checkedAt: '2026-12-04T10:00:00Z',
  api: { database: 'up', redis: 'up' },
  workers: [],
  queues: {
    email: { waiting: 0, active: 0, delayed: 0 },
    evaluation: { waiting: 3, active: 0, delayed: 0 },
    validation: { waiting: 0, active: 0, delayed: 0 },
  },
  submissions: {
    queued: 3,
    oldestQueuedAt: '2026-12-04T09:00:00Z',
    processing: 0,
    leaseExpired: 0,
    internalErrors: 0,
  },
  evidence: { pending: 0, failing: 0, rebuild: null },
  ...over,
});
const account = (over = {}) => ({
  id: 'u5',
  fullName: 'Ada Lovelace',
  email: 'ada@example.com',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerified: true,
  createdAt: '2026-11-01T10:00:00Z',
  lastSignInAt: null,
  organization: null,
  liveSessions: 2,
  history: [],
  ...over,
});

describe('/admin', () => {
  it('puts pending approvals first and shows counts and health', async () => {
    open('/admin', {
      'GET /admin/stats': () => ok(stats),
      'GET /admin/operations': () => ok(snapshot()),
    });
    expect(await screen.findByText('2 organizations are waiting for review.')).toBeInTheDocument();
    expect(await screen.findByText('No worker has been seen recently.')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Administration' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual([
      'Overview',
      'Users',
      'Organizations',
      'Challenges',
      'Skills',
      'Evidence',
      'Operations',
      'Audit',
    ]);
  });
});

describe('/admin/users', () => {
  it('searches on submit, keeping the text out of the address', async () => {
    const { fake, app } = open('/admin/users', { 'GET /admin/users': page([account()]) });
    expect(await screen.findByText('ada@example.com')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name or email'), { target: { value: 'ada@' } });
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'STUDENT' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await vi.waitFor(() =>
      expect(fake.calls.at(-1).params).toEqual({ q: 'ada@', role: 'STUDENT' }),
    );
    expect(app.router.state.location.search).toBe('?role=STUDENT');
  });

  it('shows empty and failed states', async () => {
    let down = true;
    open('/admin/users', {
      'GET /admin/users': () => (down ? NETWORK_ERROR : page([])()),
    });
    expect(await screen.findByText("Couldn't load accounts")).toBeInTheDocument();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No accounts match.')).toBeInTheDocument();
  });
});

describe('/admin/users/:id', () => {
  it('suspends only with a reason and a confirmation, warning about a lone owner', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const owner = account({
      role: 'EMPLOYER',
      organization: {
        id: 'o1',
        name: 'Acme Labs',
        status: 'ACTIVE',
        role: 'OWNER',
        otherActiveOwners: 0,
      },
    });
    const { fake } = open('/admin/users/u5', {
      'GET /admin/users/u5': () => ok(owner),
      'POST /admin/users/u5/suspend': () => ok({ ...owner, status: 'SUSPENDED', liveSessions: 0 }),
    });
    expect(await screen.findByText('Acme Labs has no other active owner')).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Suspend account' });
    fireEvent.click(button);
    expect(screen.getByText('Give a reason.')).toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Reason for suspending'), {
      target: { value: 'Shared.' },
    });
    fireEvent.click(button);
    expect(confirm.mock.calls[0][0]).toContain('no owner who can sign in');
    expect(fake.count('POST /admin/users/u5/suspend')).toBe(0);
    confirm.mockReturnValue(true);
    fireEvent.click(button);
    expect(await screen.findByText('Ada Lovelace was suspended.')).toBeInTheDocument();
    expect(fake.calls.find((c) => c.method === 'POST').body).toEqual({ reason: 'Shared.' });
    expect(screen.getByRole('button', { name: 'Reactivate account' })).toBeInTheDocument();
  });

  it('offers no change for an administrator, and says when it was already done', async () => {
    open('/admin/users/u5', { 'GET /admin/users/u5': () => ok(account({ role: 'ADMIN' })) });
    expect(
      await screen.findByText('Administrator accounts can’t be changed here.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Suspend account' })).toBeNull();
  });

  it('reloads after a conflict', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { fake } = open('/admin/users/u5', {
      'GET /admin/users/u5': () => ok(account({ status: 'SUSPENDED' })),
      'POST /admin/users/u5/reactivate': () =>
        fail(409, 'CONFLICT', 'This account is already ACTIVE.'),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Reactivate account' }));
    expect(await screen.findByText('This account is already ACTIVE.')).toBeInTheDocument();
    await vi.waitFor(() => expect(fake.count('GET /admin/users/u5')).toBeGreaterThan(1));
  });
});

describe('/admin/operations', () => {
  it('says unknown when a part can’t be read, and never shows zero for it', async () => {
    open('/admin/operations', {
      'GET /admin/operations': () => ok(snapshot({ workers: null, queues: null })),
    });
    expect(
      await screen.findByText('Worker status is unknown: it couldn’t be read.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Queue status is unknown: it couldn’t be read.')).toBeInTheDocument();
    expect(screen.queryByText(/0 waiting/)).toBeNull();
  });

  it('shows what a worker reports and checks again when asked', async () => {
    const worker = {
      roles: ['execution', 'jobs'],
      startedAt: '2026-12-04T08:00:00Z',
      at: '2026-12-04T10:00:00Z',
      sandbox: 'not-configured',
      loops: { recovery: null, evidence: '2026-12-04T10:00:00Z' },
    };
    const { fake } = open('/admin/operations', {
      'GET /admin/operations': () => ok(snapshot({ workers: [worker] })),
    });
    expect(await screen.findByText('Not configured')).toBeInTheDocument();
    expect(screen.getByText('3 waiting, 0 being processed, 0 delayed')).toBeInTheDocument();
    const before = fake.count('GET /admin/operations');
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await vi.waitFor(() => expect(fake.count('GET /admin/operations')).toBe(before + 1));
  });
});

describe('/admin/skills and /admin/audit', () => {
  it('lists retired skills with their use, with nothing to change', async () => {
    open('/admin/skills', {
      'GET /admin/skills': () =>
        ok([
          {
            id: 's1',
            name: 'Strings',
            slug: 'strings',
            category: 'ALGORITHMS',
            active: false,
            assessable: true,
            retiredAt: null,
            claims: 2,
            publishedChallenges: 1,
            evidenceRows: 0,
          },
        ]),
    });
    expect(await screen.findByText('Retired')).toBeInTheDocument();
    expect(screen.getByText(/Claims: 2/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('lists entries, filters by action and loads more', async () => {
    const entry = (id, over = {}) => ({
      id,
      at: '2026-12-04T10:00:00Z',
      action: 'USER_SUSPENDED',
      actor: { id: 'u9', fullName: 'Ada Admin' },
      target: { type: 'USER', id: null },
      subject: null,
      details: { reasonRedacted: true },
      ...over,
    });
    const { fake } = open('/admin/audit', {
      'GET /admin/audit-logs': (call) =>
        call.params.cursor ? page([entry('a2', { actor: null })])() : page([entry('a1')], 'next')(),
    });
    expect(await screen.findByText('Reason removed: Yes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText(/By Not recorded/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'ORG_APPROVED' } });
    await vi.waitFor(() => expect(fake.calls.at(-1).params).toEqual({ action: 'ORG_APPROVED' }));
  });
});
