/**
 * Writes this worker's sign of life to Redis for the admin operations page: its
 * roles, what it last saw of the sandbox and when its loops last finished. The key
 * expires by itself, so a killed worker disappears. The id is random: nothing about
 * the machine or process is written.
 */
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { CAPABILITY_STATE, HEARTBEAT, SANDBOX_STATE } from '@proofwork/shared/constants';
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
 * Whether a timed loop is doing its work: a hung or always-failing one stops being
 * `ok` although the process, and this heartbeat, carry on.
 */
export function loopState({ lastSuccess, startedAt, intervalMs, now }) {
  const limit = Math.max(3 * intervalMs, HEARTBEAT.LOOP_STALE_MS);
  if (now - (lastSuccess ?? startedAt) > limit) return CAPABILITY_STATE.FAILING;
  return lastSuccess ? CAPABILITY_STATE.OK : CAPABILITY_STATE.STARTING;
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
 * @param {{ recovery?: number, evidence?: number }} [options.intervals] of the loops
 *   this worker runs
 * @param {() => object} [options.consumers] the queue consumers' states
 */
export function createHeartbeat({
  redisUrl,
  roles,
  sandbox,
  logger,
  clock = systemClock,
  intervalMs = HEARTBEAT.INTERVAL_MS,
  ttlMs = HEARTBEAT.TTL_MS,
  intervals = {},
  consumers = () => ({}),
}) {
  const key = `${HEARTBEAT.PREFIX}${randomUUID()}`;
  const started = clock.now();
  const startedAt = started.toISOString();
  const loops = { recovery: null, evidence: null };
  let connection;
  let loop;

  function capabilities() {
    const now = clock.now().getTime();
    const state = consumers();
    for (const [name, intervalMs] of Object.entries(intervals)) {
      state[name] = loopState({
        lastSuccess: loops[name] && Date.parse(loops[name]),
        startedAt: started.getTime(),
        intervalMs,
        now,
      });
    }
    return state;
  }

  async function beat() {
    const value = heartbeatSchema.parse({
      roles,
      startedAt,
      at: clock.now().toISOString(),
      sandbox: await sandbox(),
      loops,
      capabilities: capabilities(),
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
