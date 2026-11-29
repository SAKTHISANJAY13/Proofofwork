import net from 'node:net';
import { Redis } from 'ioredis';

/** The redis-test container: docker compose --profile test up -d redis-test */
export const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';

export const connect = (url = REDIS_URL, options = {}) => {
  const client = new Redis(url, { maxRetriesPerRequest: null, ...options });
  client.on('error', () => {}); // tests cut connections on purpose
  return client;
};

/** A connection that fails fast, like the API's and the sweeper's. */
export const connectFailFast = (url = REDIS_URL) =>
  connect(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });

export const ready = (client) =>
  client.status === 'ready' ? Promise.resolve() : new Promise((r) => client.once('ready', r));

/** BullMQ's own INFO: the second on a connection, after ioredis's ready check. */
const BULLMQ_SETUP_STEP = /\$4\r\ninfo\r\n/gi;

/**
 * A TCP relay in front of Redis, so a test can take Redis away from one client and
 * give it back: the same connection sees an outage and reconnects.
 *
 * @param {object} [options]
 * @param {{ connection: string, awayMs: number }} [options.outageDuringSetup] once, as
 *   BullMQ sets up a queue on the named connection, take Redis away for that long
 */
export async function createRedisRelay({ outageDuringSetup } = {}) {
  const target = new URL(REDIS_URL);
  let tripped = false;
  let returning = null;
  const sockets = new Set();
  let server;
  let port = 0;

  const listen = () =>
    new Promise((resolve) => {
      server = net.createServer((client) => {
        const upstream = net.connect(Number(target.port), target.hostname);
        for (const socket of [client, upstream]) {
          sockets.add(socket);
          socket.on('error', () => {});
          socket.on('close', () => {
            client.destroy();
            upstream.destroy();
            sockets.delete(socket);
          });
        }
        upstream.pipe(client);
        let sent = '';
        client.on('data', (data) => {
          if (outageDuringSetup && !tripped) {
            sent += data.toString('latin1');
            const steps = sent.match(BULLMQ_SETUP_STEP)?.length ?? 0;
            if (steps >= 2 && sent.includes(outageDuringSetup.connection)) {
              tripped = true;
              void cut().then(() => {
                returning = setTimeout(listen, outageDuringSetup.awayMs);
              });
              return;
            }
          }
          upstream.write(data);
        });
      });
      server.listen(port, '127.0.0.1', () => {
        port = server.address().port;
        resolve();
      });
    });

  async function cut() {
    const closed = new Promise((resolve) => server.close(resolve));
    for (const socket of sockets) socket.destroy();
    await closed;
  }

  await listen();
  return {
    url: `redis://127.0.0.1:${port}`,
    cut,
    restore: listen,
    /** Whether the outage during set-up has happened. */
    tripped: () => tripped,
    close: () => {
      clearTimeout(returning);
      return server.listening ? cut() : Promise.resolve();
    },
  };
}
