/**
 * Writes this worker's sign of life to Redis for the admin operations page: its
 * roles, what it last saw of the sandbox and when its loops last finished. The key
 * expires by itself, so a killed worker disappears. The id is random: nothing about
 * the machine or process is written.
 */
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { HEARTBEAT, SANDBOX_STATE } from '@proofwork/shared/constants';
import { heartbeatSchema } from '@proofwork/shared/queues';
import { createLoop } from '../submissions/loop.js';

const systemClock = Object.freeze({ now: () => new Date() });
/** A slow sandbox must not stop the beat. */
const PROBE_MS = 5_000;

/**
 * The sandbox state a worker reports, from the health check it already runs before
 * taking work. null without the execution role.
 *
 * @param {string[]} roles
 * @param {{ ready: () => Promise<boolean> } | undefined} health absent: no sandbox configured
 * @param {number} [timeoutMs]
 */
export function sandboxProbe(roles, health, timeoutMs = PROBE_MS) {
  return async () => {
    if (!roles.includes('execution')) return null;
    if (!health) return SANDBOX_STATE.NOT_CONFIGURED;
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    try {
      return (await Promise.race([health.ready(), late]))
        ? SANDBOX_STATE.READY
        : SANDBOX_STATE.UNAVAILABLE;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * @param {object} options
 * @param {string} options.redisUrl
 * @param {string[]} options.roles
 * @param {() => Promise<string | null>} options.sandbox
 * @param {import('pino').Logger} options.logger
 * @param {object} [options.clock]
 * @param {number} [options.intervalMs]
 * @param {number} [options.ttlMs]
 */
export function createHeartbeat({
  redisUrl,
  roles,
  sandbox,
  logger,
  clock = systemClock,
  intervalMs = HEARTBEAT.INTERVAL_MS,
  ttlMs = HEARTBEAT.TTL_MS,
}) {
  const key = `${HEARTBEAT.PREFIX}${randomUUID()}`;
  const startedAt = clock.now().toISOString();
  const loops = { recovery: null, evidence: null };
  let connection;
  let loop;

  async function beat() {
    const value = heartbeatSchema.parse({
      roles,
      startedAt,
      at: clock.now().toISOString(),
      sandbox: await sandbox(),
      loops,
    });
    await connection.set(key, JSON.stringify(value), 'PX', ttlMs);
  }

  return {
    /** A loop finished a turn. @param {'recovery' | 'evidence'} name */
    succeeded(name) {
      loops[name] = clock.now().toISOString();
    },
    start() {
      connection = new Redis(redisUrl, {
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        connectionName: 'worker-heartbeat',
      });
      connection.on('error', () => {}); // the other connections report an outage
      loop = createLoop({
        task: beat,
        intervalMs,
        onError: (err) => logger.debug({ err: err.name }, 'Could not write the heartbeat'),
      });
      // The first beat once connected; later ones on the timer.
      connection.once('ready', () => loop.start());
    },
    async stop() {
      await loop?.stop();
      await connection?.del(key).catch(() => {});
      connection?.disconnect();
    },
  };
}
