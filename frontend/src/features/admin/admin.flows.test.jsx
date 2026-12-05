import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { NETWORK_ERROR, employer, fail, ok } from '../../test/fakeBackend.js';
import {
  installOrganizationBackend,
  installReviewBackend,
  reviewOrg,
} from '../../test/organizationBackend.js';

afterEach(() => vi.restoreAllMocks());

const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const confirming = (answer = true) => vi.spyOn(window, 'confirm').mockReturnValue(answer);
const posts = (fake) => fake.calls.filter((c) => c.method === 'POST');
const LIST = '/admin/organizations';

const many = (n, status = 'PENDING') =>
  Array.from({ length: n }, (_, i) => reviewOrg({ id: `o${i + 1}`, name: `Org ${i + 1}`, status }));

async function openDetail(options) {
  const fake = installReviewBackend(options);
  const utils = renderApp(`${LIST}/o1`);
  await screen.findByRole('region', { name: 'Decision' });
  return { fake, ...utils };
}

describe('review list', () => {
  it('starts with the pending queue, each row opening the organization', async () => {
    const fake = installReviewBackend({ organizations: many(2) });
    renderApp(LIST);
    const link = await screen.findByRole('link', { name: /Org 1/ });
    expect(link).toHaveAttribute('href', `${LIST}/o1`);
    expect(link).toHaveTextContent('Waiting for review');
    expect(screen.getByLabelText('Status')).toHaveValue('PENDING');
    expect(fake.calls.find((c) => c.path === LIST).params).toEqual({ status: 'PENDING' });
  });

  it('filters by status, keeping it in the address', async () => {
    installReviewBackend({
      organizations: [
        reviewOrg({ name: 'Waiting Co' }),
        reviewOrg({ id: 'o2', name: 'Paused Co', status: 'SUSPENDED' }),
      ],
    });
    const { router } = renderApp(LIST);
    await screen.findByRole('link', { name: /Waiting Co/ });
    type('Status', 'SUSPENDED');
    expect(await screen.findByRole('link', { name: /Paused Co/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Waiting Co/ })).toBeNull();
    expect(router.state.location.search).toBe('?status=SUSPENDED');
  });

  it('ignores a made-up status in the address', async () => {
    const fake = installReviewBackend();
    renderApp(`${LIST}?status=DELETED`);
    await screen.findByRole('link', { name: /Acme Labs/ });
    expect(fake.calls.find((c) => c.path === LIST).params).toEqual({ status: 'PENDING' });
  });

  it('loads further pages with the server’s cursor', async () => {
    const fake = installReviewBackend({ organizations: many(3), pageSize: 2 });
    renderApp(LIST);
    await screen.findByRole('link', { name: /Org 2/ });
    expect(screen.queryByRole('link', { name: /Org 3/ })).toBeNull();
    click('Load more');
    expect(await screen.findByRole('link', { name: /Org 3/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Org 1/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(fake.calls.filter((c) => c.path === LIST).at(-1).params).toEqual({
      status: 'PENDING',
      cursor: '2',
    });
  });

  it('has an empty state', async () => {
    installReviewBackend({ organizations: [] });
    renderApp(LIST);
    expect(await screen.findByText('No organizations are waiting for review.')).toBeInTheDocument();
  });

  it('shows an error with retry', async () => {
    const fake = installReviewBackend({ routes: { [`GET ${LIST}`]: () => NETWORK_ERROR } });
    renderApp(LIST);
    expect(await screen.findByText("Couldn't load organizations")).toBeInTheDocument();
    fake.routes[`GET ${LIST}`] = () => ({
      status: 200,
      data: { data: [reviewOrg()], meta: { nextCursor: null } },
    });
    click('Try again');
    expect(await screen.findByRole('link', { name: /Acme Labs/ })).toBeInTheDocument();
  });

  it('is reachable from the admin home and header', async () => {
    const counts = { ACTIVE: 0, SUSPENDED: 0 };
    installReviewBackend().routes['GET /admin/stats'] = () =>
      ok({
        users: { STUDENT: counts, EMPLOYER: counts, ADMIN: counts },
        organizations: { PENDING: 1, ACTIVE: 0 },
        challenges: { PUBLISHED: 0, DRAFT: 0 },
      });
    renderApp('/admin');
    expect(await screen.findByRole('link', { name: 'Review organizations' })).toHaveAttribute(
      'href',
      LIST,
    );
    const nav = screen.getByRole('navigation', { name: 'Administration' });
    expect(within(nav).getByRole('link', { name: 'Organizations' })).toHaveAttribute('href', LIST);
  });

  it('draws the overview before the counts arrive, never as zero', async () => {
    installReviewBackend().routes['GET /admin/stats'] = () => new Promise(() => {});
    renderApp('/admin');
    const platform = await screen.findByRole('region', { name: 'Platform' });
    expect(within(platform).getByText('Students')).toBeInTheDocument();
    expect(platform).toHaveTextContent('–');
    expect(platform).not.toHaveTextContent('0');
    expect(screen.getByText('Loading counts…')).toBeInTheDocument();
  });

  it('is not for employers', async () => {
    const fake = installOrganizationBackend({ user: employer });
    const { router } = renderApp(LIST);
    await waitFor(() => expect(router.state.location.pathname).toBe('/employer'));
    expect(fake.calls.filter((c) => c.path.startsWith('/admin'))).toEqual([]);
  });
});

describe('reviewing an organization', () => {
  it('shows the submitted details, owners and history', async () => {
    await openDetail();
    expect(screen.getByRole('heading', { level: 1, name: 'Acme Labs' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /acme\.example/ })).toHaveAttribute(
      'rel',
      'noopener noreferrer nofollow',
    );
    expect(screen.getByRole('region', { name: 'Owners' })).toHaveTextContent(
      'grace@example.com · Email verified',
    );
    expect(screen.getByRole('region', { name: 'History' })).toHaveTextContent('Created');
  });

  it('approves the version that was shown, after confirming', async () => {
    const { fake } = await openDetail({ organizations: [reviewOrg({ revision: 3 })] });
    const confirm = confirming(false);
    click('Approve');
    expect(posts(fake)).toHaveLength(0);
    confirm.mockReturnValue(true);
    click('Approve');
    expect(await screen.findByText('Acme Labs was approved.')).toBeInTheDocument();
    expect(posts(fake)[0]).toMatchObject({
      path: `${LIST}/o1/approve`,
      body: { revision: 3 },
    });
    expect(screen.getByRole('button', { name: 'Suspend' })).toBeInTheDocument();
  });

  it('rejects only with a reason', async () => {
    const { fake } = await openDetail();
    confirming();
    click('Reject');
    expect(screen.getByText('Give a reason.')).toBeInTheDocument();
    expect(screen.getByLabelText('Reason for not approving')).toHaveFocus();
    expect(posts(fake)).toHaveLength(0);

    type('Reason for not approving', '  Add a description.  ');
    click('Reject');
    expect(await screen.findByText('Acme Labs was not approved.')).toBeInTheDocument();
    expect(posts(fake)[0].body).toEqual({ revision: 1, reason: 'Add a description.' });
    expect(screen.getByRole('region', { name: 'History' })).toHaveTextContent('Add a description.');
    expect(screen.getByText(/Nothing to decide/)).toBeInTheDocument();
  });

  it('a changed organization is reloaded instead of approved (P5-11)', async () => {
    const { fake } = await openDetail();
    fake.routes[`POST ${LIST}/o1/approve`] = () => {
      Object.assign(fake.state.organizations[0], { name: 'Swapped Name', revision: 2 });
      fake.state.organizations[0] = { ...fake.state.organizations[0] };
      fake.routes[`GET ${LIST}/o1`] = () => ok(fake.state.organizations[0]);
      return fail(409, 'STALE_REVIEW', 'The organization changed after you opened it.');
    };
    confirming();
    click('Approve');
    expect(await screen.findByRole('alert')).toHaveTextContent('changed after you opened it');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Swapped Name' }),
    ).toBeInTheDocument();
  });

  it('a status changed by someone else is reloaded', async () => {
    const { fake } = await openDetail();
    fake.routes[`POST ${LIST}/o1/approve`] = () => {
      fake.routes[`GET ${LIST}/o1`] = () => ok(reviewOrg({ status: 'ACTIVE' }));
      return fail(409, 'CONFLICT', 'This action needs a PENDING organization.');
    };
    confirming();
    click('Approve');
    expect(await screen.findByRole('alert')).toHaveTextContent('status has changed');
    expect(await screen.findByRole('button', { name: 'Suspend' })).toBeInTheDocument();
  });

  it('suspends with a reason and reactivates', async () => {
    const { fake } = await openDetail({ organizations: [reviewOrg({ status: 'ACTIVE' })] });
    confirming();
    type('Reason for suspending', 'Reported for spam.');
    click('Suspend');
    expect(await screen.findByText('Acme Labs was suspended.')).toBeInTheDocument();
    expect(posts(fake)[0].body).toEqual({ reason: 'Reported for spam.' });

    click('Reactivate');
    expect(await screen.findByText('Acme Labs was reactivated.')).toBeInTheDocument();
    expect(posts(fake)[1]).toMatchObject({ path: `${LIST}/o1/reactivate`, body: {} });
  });

  it('asks before leaving with an unsent reason', async () => {
    const { router } = await openDetail();
    const confirm = confirming(false);
    type('Reason for not approving', 'Half written');
    fireEvent.click(screen.getByRole('link', { name: 'Back to the list' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(router.state.location.pathname).toBe(`${LIST}/o1`);
  });

  it('says when the organization does not exist', async () => {
    installReviewBackend({
      routes: { [`GET ${LIST}/o1`]: () => fail(404, 'NOT_FOUND', 'Organization not found.') },
    });
    renderApp(`${LIST}/o1`);
    expect(await screen.findByRole('alert')).toHaveTextContent('Organization not found.');
    expect(screen.getByRole('link', { name: 'Back to the list' })).toBeInTheDocument();
  });
});
