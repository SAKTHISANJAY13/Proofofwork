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
  it('shows the counts and recalculates only after confirmation, sending nothing', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const fake = open({
      'GET /admin/evidence': () => ok(overview),
      'POST /admin/evidence/recalculate': () => ok({ marked: 5 }, 202),
    });
    expect(await screen.findByText('2 available (too few)')).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Recalculate all' });
    fireEvent.click(button);
    expect(fake.count('POST /admin/evidence/recalculate')).toBe(0);
    confirm.mockReturnValue(true);
    fireEvent.click(button);
    expect(await screen.findByText('5 students marked for recalculation.')).toBeInTheDocument();
    expect(fake.calls.find((c) => c.method === 'POST').body).toEqual({});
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
