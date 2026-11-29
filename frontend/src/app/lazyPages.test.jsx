import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderApp } from '../test/renderApp.jsx';
import { installStudentChallenges } from '../test/challengeBackend.js';

/** The download of a page loaded on demand fails (offline, or replaced by a deploy). */
vi.mock('../features/challenges/pages/ChallengeListPage.jsx', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});

afterEach(() => vi.restoreAllMocks());

describe('pages loaded on demand', () => {
  it('a failed download shows the error page, which can reload', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload });
    installStudentChallenges();
    renderApp('/challenges');
    expect(
      await screen.findByRole('heading', { name: 'Something went wrong' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/dynamically imported/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reload the page' }));
    expect(reload).toHaveBeenCalled();
  });
});
