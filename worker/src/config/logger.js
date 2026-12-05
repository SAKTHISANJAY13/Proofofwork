import pino from 'pino';
import { safeError } from '@proofwork/shared/logging';

/** Structured logger; pretty-printed in development, JSON elsewhere. */
export function createLogger({ level = 'info', pretty = false, roles = [], destination } = {}) {
  const options = {
    level,
    base: { service: 'worker', roles },
    // Never an error's message: it can quote stored data.
    serializers: { err: safeError },
    transport: pretty
      ? {
          target: 'pino-pretty',
          options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' },
        }
      : undefined,
  };
  // Tests pass a stream to capture output; the default is stdout.
  return destination ? pino(options, destination) : pino(options);
}
