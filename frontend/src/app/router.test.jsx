import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderApp } from '../test/renderApp.jsx';
import { baseRoutes, installFakeBackend, ok } from '../test/fakeBackend.js';

describe('router', () => {
  it('renders the home page inside the layout, with guest navigation', async () => {
    installFakeBackend(
      baseRoutes({
        'GET /health': () =>
          ok({ status: 'ok', services: { mongodb: 'connected', redis: 'connected' } }),
      }),
    );
    renderApp('/');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/prove it/i);
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(await screen.findByText(/API healthy · MongoDB connected/)).toBeInTheDocument();
  });

  it('renders the not-found page for unknown routes', async () => {
    installFakeBackend(baseRoutes());
    renderApp('/this/does/not/exist');
    expect(screen.getByRole('heading', { name: /page not found/i })).toBeInTheDocument();
  });
});
