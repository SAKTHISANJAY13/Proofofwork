import pino from 'pino';

/** Structured logger; pretty-printed in development, JSON elsewhere. */
export function createLogger({ level = 'info', pretty = false, roles = [] } = {}) {
  return pino({
    level,
    base: { service: 'worker', roles },
    transport: pretty
      ? {
          target: 'pino-pretty',
          options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' },
        }
      : undefined,
  });
}
