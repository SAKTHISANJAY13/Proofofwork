import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { baseRoutes, clearCookies, installFakeBackend } from '../test/fakeBackend.js';
import { renderApp } from '../test/renderApp.jsx';

beforeEach(clearCookies);

describe('focus between pages', () => {
  it('moves to the content when the followed link is gone with its page', async () => {
    installFakeBackend(baseRoutes());
    renderApp('/this/does/not/exist');
    const back = await screen.findByRole('link', { name: /Back to home/ });
    expect(screen.getByRole('main')).not.toHaveFocus();
    back.focus();
    fireEvent.click(back);
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
  });
});
