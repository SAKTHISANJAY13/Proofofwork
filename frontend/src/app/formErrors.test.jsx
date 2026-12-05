import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderApp } from '../test/renderApp.jsx';
import { baseRoutes, fail, installFakeBackend, setCsrfCookie } from '../test/fakeBackend.js';

const type = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const focused = (label) => waitFor(() => expect(screen.getByLabelText(label)).toHaveFocus());

describe('failed submissions on real forms', () => {
  it.each([
    ['/login', 'Sign in', 'Email'],
    ['/register', 'Create account', 'Full name'],
    ['/forgot-password', 'Send reset link', 'Email'],
    ['/reset-password#token=tok_reset_abcdefghijklmnop', 'Update password', 'New password'],
  ])('%s focuses its first invalid field', async (path, button, label) => {
    installFakeBackend(baseRoutes());
    renderApp(path);
    await screen.findByRole('button', { name: button });
    click(button);
    await focused(label);
    expect(screen.getByLabelText(label)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(label)).toHaveAccessibleDescription(/./);
  });

  it('announces a failure that belongs to no field, once', async () => {
    setCsrfCookie();
    installFakeBackend(
      baseRoutes({
        'POST /auth/login': () => fail(401, 'INVALID_CREDENTIALS', 'Email or password is wrong'),
      }),
    );
    renderApp('/login');
    await screen.findByLabelText('Email');
    type('Email', 'ada@example.com');
    type('Password', 'not the password');
    click('Sign in');
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is wrong');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
});
