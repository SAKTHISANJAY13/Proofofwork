/**
 * Email transports. Only "console" exists in Phase 3; a Resend transport with the
 * same send() contract is added in Phase 14.
 *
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
