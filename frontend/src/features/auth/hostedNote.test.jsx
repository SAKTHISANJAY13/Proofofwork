import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { fail, installFakeBackend } from '../../test/fakeBackend.js';
import { renderApp } from '../../test/renderApp.jsx';

afterEach(() => vi.unstubAllEnvs());

describe('sign-in page and a sleeping free-tier server', () => {
  const open = () => {
    installFakeBackend({ 'GET /auth/me': () => fail(401, 'UNAUTHENTICATED') });
    renderApp('/login');
  };

  it('tells people on the hosted demo that the first request can take up to a minute', async () => {
    vi.stubEnv('VITE_CODE_EXECUTION', 'disabled');
    open();
    expect(await screen.findByText(/free hosting.*up to a minute/)).toBeInTheDocument();
  });

  it('says nothing of the kind in any other build', async () => {
    vi.stubEnv('VITE_CODE_EXECUTION', 'enabled');
    open();
    await screen.findByRole('button', { name: 'Sign in' });
    expect(screen.queryByText(/free hosting/)).toBeNull();
  });
});
