import { Redis } from 'ioredis';

/**
 * Redis client for the API (rate limits + enqueueing jobs).
 *
 * enableOfflineQueue: false makes commands fail immediately while Redis is down
 * instead of piling up in memory. That is what lets security-critical rate limits
 * fail closed (503) rather than hang or silently allow requests.
 */
export function createRedis(url, logger, { name = 'api' } = {}) {
  const client = new Redis(url, {
    connectionName: name,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });

  // ioredis emits 'error' on every failed reconnect; log state changes only.
  let lastState = null;
  const log = (state, fn) => {
    if (state !== lastState) fn();
    lastState = state;
  };
  client.on('ready', () => log('ready', () => logger.info('Redis connected')));
  client.on('error', (err) =>
    log('error', () => logger.warn({ err: err.message }, 'Redis unavailable')),
  );
  client.on('end', () => log('end', () => logger.info('Redis connection closed')));
  return client;
}

export function getRedisState(client) {
  if (client.status === 'ready') return 'connected';
  if (['connecting', 'connect', 'reconnecting'].includes(client.status)) return 'connecting';
  return 'disconnected';
}

export async function pingRedis(client, timeoutMs = 1000) {
  if (client.status !== 'ready') return false;
  try {
    await Promise.race([
      client.ping(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('ping timeout')), timeoutMs)),
    ]);
    return true;
  } catch {
    return false;
  }
}

/** Resolve when the client is ready or after timeoutMs, whichever comes first. Never rejects. */
export function waitForRedis(client, timeoutMs) {
  if (client.status === 'ready') return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      client.off('ready', onReady);
      resolve(false);
    }, timeoutMs);
    function onReady() {
      clearTimeout(timer);
      resolve(true);
    }
    client.once('ready', onReady);
  });
}
