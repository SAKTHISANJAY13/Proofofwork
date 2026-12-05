import pino from 'pino';
import { safeError } from '@proofwork/shared/logging';

/**
 * Structured JSON logger. In development the output is piped through pino-pretty
 * for readability; in production it stays as JSON for log aggregation.
 * Sensitive fields are redacted so they can never reach the logs by accident.
 */
export function createLogger({ level = 'info', pretty = false, destination } = {}) {
  return pino(
    {
      level,
      base: { service: 'api' },
      // Never an error's message: it can quote stored data.
      serializers: { err: safeError },
      redact: {
        paths: [
          'req.headers.cookie',
          'req.headers.authorization',
          'req.headers["x-csrf-token"]',
          'res.headers["set-cookie"]',
          '*.password',
          '*.currentPassword',
          '*.newPassword',
          '*.token',
          '*.refreshToken',
          '*.accessToken',
          '*.sealedToken',
          // Source code is never logged on purpose; this catches a mistake.
          'sourceCode',
          '*.sourceCode',
          '*.*.sourceCode',
          'req.headers["x-profile-token"]', // public-profile token (app.js masks it too)
        ],
        censor: '[redacted]',
      },
      transport: pretty
        ? {
            target: 'pino-pretty',
            options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' },
          }
        : undefined,
    },
    destination, // tests pass a stream to capture output; default is stdout
  );
}
