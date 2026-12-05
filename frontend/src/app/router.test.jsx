import { describe, it, expect } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { renderApp } from '../test/renderApp.jsx';
import { routes } from './router.jsx';
import { baseRoutes, installFakeBackend } from '../test/fakeBackend.js';

describe('router', () => {
  it('renders the home page inside the layout, with guest navigation', async () => {
    const fake = installFakeBackend(baseRoutes());
    renderApp('/');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/prove it/i);
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Register as an employer' })).toHaveAttribute(
      'href',
      '/register?role=EMPLOYER',
    );
    // Infrastructure health is for administrators, not the public page.
    expect(screen.queryByText(/MongoDB|API healthy/)).toBeNull();
    expect(fake.calls.some((c) => c.path === '/health')).toBe(false);
    // The page must not suggest that grading is offered as a service.
    expect(screen.getByText(/runs only on local development installations/)).toBeInTheDocument();
  });

  it('renders the not-found page for unknown routes', async () => {
    installFakeBackend(baseRoutes());
    renderApp('/this/does/not/exist');
    expect(screen.getByRole('heading', { name: /page not found/i })).toBeInTheDocument();
  });
});

describe('document titles', () => {
  const title = (name) => waitFor(() => expect(document.title).toBe(name));

  it('follows client-side navigation, redirects and unknown addresses', async () => {
    installFakeBackend(baseRoutes());
    const { router } = renderApp('/');
    await title('Evidence-based skill verification | ProofWork');
    await act(() => router.navigate('/login'));
    await title('Sign In | ProofWork');
    await act(() => router.navigate('/register'));
    await title('Create Account | ProofWork');
    // Signed out: a protected page redirects, and the title is the destination's.
    await act(() => router.navigate('/admin'));
    await title('Sign In | ProofWork');
    await act(() => router.navigate('/nothing-here'));
    await title('Page Not Found | ProofWork');
  });

  it('names every page of the route table', () => {
    const unnamed = [];
    const walk = (list) => {
      for (const route of list) {
        // A route with children only lays them out or guards them.
        if (route.children) walk(route.children);
        else if (!route.handle?.title) unnamed.push(route.path);
      }
    };
    walk(routes);
    expect(unnamed).toEqual([]);
  });
});
