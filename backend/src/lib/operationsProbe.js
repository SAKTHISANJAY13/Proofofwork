/**
 * What the admin operations page reads from Redis: the workers' heartbeats and how
 * many jobs each queue holds. Read only. Rejects if Redis doesn't answer in time, so
 * "unknown" is never shown as zero.
 */
import { Queue } from 'bullmq';
import { HEARTBEAT } from '@proofwork/shared/constants';
import { QUEUES, createRecoveringQueue, heartbeatSchema } from '@proofwork/shared/queues';

const TIMEOUT_MS = 2_000;
/** Far more workers than this application runs. */
const WORKERS_MAX = 50;

async function answeredWithin(timeoutMs, operation) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Redis did not answer in time')), timeoutMs);
  });
  try {
    return await Promise.race([operation(), late]);
  } finally {
    clearTimeout(timer);
  }
}

const parse = (text) => {
  try {
    return heartbeatSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
};

export function createOperationsProbe(redis, { timeoutMs = TIMEOUT_MS } = {}) {
  const producers = Object.entries({
    email: QUEUES.EMAIL,
    evaluation: QUEUES.EVALUATION,
    validation: QUEUES.VALIDATION,
  }).map(([name, queueName]) => [
    name,
    createRecoveringQueue(() => {
      const queue = new Queue(queueName, { connection: redis });
      queue.on('error', () => {}); // the Redis client reports connection errors
      return queue;
    }),
  ]);

  async function heartbeats() {
    const keys = new Set();
    let cursor = '0';
    do {
      const [next, found] = await redis.scan(cursor, 'MATCH', `${HEARTBEAT.PREFIX}*`, 'COUNT', 200);
      cursor = next;
      for (const key of found) keys.add(key);
    } while (cursor !== '0' && keys.size < WORKERS_MAX);
    if (!keys.size) return [];
    const values = await redis.mget(...[...keys].slice(0, WORKERS_MAX));
    // Anything that isn't exactly a heartbeat is ignored.
    return values.map((value) => value && parse(value)).filter(Boolean);
  }

  async function counts() {
    const entries = await Promise.all(
      producers.map(async ([name, producer]) => {
        const { waiting, active, delayed } = await producer
          .get()
          .getJobCounts('waiting', 'active', 'delayed');
        return [name, { waiting, active, delayed }];
      }),
    );
    return Object.fromEntries(entries);
  }

  return {
    workers: () => answeredWithin(timeoutMs, heartbeats),
    queues: () => answeredWithin(timeoutMs, counts),
    async close() {
      await Promise.all(producers.map(([, producer]) => producer.close().catch(() => {})));
    },
  };
}
