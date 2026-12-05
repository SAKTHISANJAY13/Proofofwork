/**
 * Email transports. Everything provider-specific belongs in this folder; the
 * processor knows only this contract:
 *
 *   send({ to, subject, text, idempotencyKey, signal }) → resolves once the message
 *   is ACCEPTED for delivery (not delivered), or throws. Throw an
 *   `EmailTransportError` with `permanent: true` when trying again can't help.
 *   `idempotencyKey` is the same for every attempt of one email, for a provider that
 *   can refuse duplicates. Stop when `signal` aborts.
 *
 * Only "console" exists. A real provider is not chosen or approved.
 */

/** `code` is a fixed name chosen by the transport, never text from a provider. */
export class EmailTransportError extends Error {
  constructor(code, { permanent = false } = {}) {
    super(`Email transport failed (${code})`);
    this.name = 'EmailTransportError';
    this.code = code;
    this.permanent = permanent;
  }
}

/**
 * The console transport writes straight to stdout (not through the logger), so email
 * contents, which include single-use links, never enter structured log storage.
 */
export function createConsoleTransport({ from, write = (s) => process.stdout.write(s) }) {
  return {
    async send({ to, subject, text }) {
      const line = '─'.repeat(64);
      write(
        `\n${line}\n EMAIL (console transport, development only)\n From:    ${from}\n To:      ${to}\n Subject: ${subject}\n${line}\n${text}\n${line}\n\n`,
      );
    },
  };
}

/**
 * The configured transport. There is no fallback: anything not handled here stops
 * the worker, and the console is refused in production here as well as in env.js.
 */
export function createTransport(env, { write } = {}) {
  if (env.EMAIL_TRANSPORT === 'console' && env.NODE_ENV !== 'production') {
    return createConsoleTransport({ from: env.EMAIL_FROM, write });
  }
  throw new Error('No usable email transport is configured');
}
