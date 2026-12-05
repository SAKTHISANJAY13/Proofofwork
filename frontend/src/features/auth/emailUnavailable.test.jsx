import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { noteEmailDelivery } from '../../services/emailDelivery.js';
import { fail, installFakeBackend, setCsrfCookie } from '../../test/fakeBackend.js';
import { renderApp } from '../../test/renderApp.jsx';

afterEach(() => noteEmailDelivery({}));

describe('asking for a reset link while email can’t be delivered', () => {
  const run = async (headers) => {
    setCsrfCookie();
    installFakeBackend({
      'GET /auth/me': () => fail(401, 'UNAUTHENTICATED'),
      'POST /auth/forgot-password': () => ({ status: 204, headers }),
    });
    renderApp('/forgot-password');
    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
  };

  it('does not claim a link was sent', async () => {
    await run({ 'x-email-delivery': 'unavailable' });
    expect(await screen.findByText(/no reset link has been sent/)).toBeInTheDocument();
    expect(screen.queryByText(/we've sent a link/)).toBeNull();
  });

  it('says what it always did otherwise', async () => {
    await run({});
    expect(await screen.findByText(/we've sent a link/)).toBeInTheDocument();
  });
});

describe('opening the check-your-email page directly', () => {
  const open = (headers) => {
    installFakeBackend({
      'GET /auth/me': () => ({ ...fail(401, 'UNAUTHENTICATED'), headers }),
    });
    renderApp('/check-email');
  };

  it('learns from the signed-out answer that nothing was sent', async () => {
    open({ 'x-email-delivery': 'unavailable' });
    expect(await screen.findByText(/no verification email has/)).toBeInTheDocument();
    expect(screen.queryByText(/We've sent next steps/)).toBeNull();
  });

  it('says what it always did otherwise', async () => {
    open({});
    expect(await screen.findByText(/We've sent next steps/)).toBeInTheDocument();
  });
});
