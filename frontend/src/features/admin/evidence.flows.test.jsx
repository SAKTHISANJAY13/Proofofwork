import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderApp } from '../../test/renderApp.jsx';
import { NETWORK_ERROR, ok } from '../../test/fakeBackend.js';
import { admin, installOrganizationBackend } from '../../test/organizationBackend.js';

afterEach(() => vi.restoreAllMocks());

const overview = {
  rulesVersion: 'v1',
  students: { total: 5, pending: 2, failing: 1, outdatedRules: 0 },
  oldestPendingAt: '2026-11-01T10:00:00Z',
  requiredAvailable: 4,
  availability: [{ name: 'Strings', slug: 'strings', available: 2 }],
};
const open = (routes) => {
  const fake = installOrganizationBackend({ user: admin, organization: null, routes });
  renderApp('/admin/evidence');
  return fake;
};

describe('/admin/evidence', () => {
  it('shows the counts and asks for a recalculation only after confirmation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    let rebuild = null;
    const fake = open({
      'GET /admin/evidence': () => ok({ ...overview, rebuild }),
      'POST /admin/evidence/recalculate': () => {
        rebuild = {
          status: 'RUNNING',
          total: 5,
          marked: 2,
          failed: 0,
          requestedAt: '2026-12-01T10:00:00Z',
        };
        return ok({ rebuild }, 202);
      },
    });
    expect(await screen.findByText('2 available (too few)')).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Recalculate all' });
    fireEvent.click(button);
    expect(fake.count('POST /admin/evidence/recalculate')).toBe(0);
    confirm.mockReturnValue(true);
    fireEvent.click(button);
    expect(await screen.findByText(/in progress. Marked 2 of 5/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Recalculate all' })).toBeDisabled();
    expect(fake.calls.find((c) => c.method === 'POST').body).toEqual({});
  });

  it('reports a finished rebuild with its counts, without claiming everyone was marked', async () => {
    const rebuild = {
      status: 'COMPLETED',
      total: 5,
      marked: 3,
      failed: 2,
      requestedAt: '2026-12-01T10:00:00Z',
    };
    open({ 'GET /admin/evidence': () => ok({ ...overview, rebuild }) });
    expect(
      await screen.findByText(/rebuild finished. Marked 3 of 5; 2 couldn’t be marked/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/every student marked/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Recalculate all' })).toBeEnabled();
  });

  it('offers to retry after a failure', async () => {
    let down = true;
    open({ 'GET /admin/evidence': () => (down ? NETWORK_ERROR : ok(overview)) });
    expect(await screen.findByText("Couldn't load evidence status")).toBeInTheDocument();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Students with results')).toBeInTheDocument();
  });
});
