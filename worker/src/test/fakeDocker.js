/**
 * A stand-in for the Docker daemon on a Unix socket, speaking just enough of its API
 * for the sandbox adapter. **Nothing runs and nothing is isolated**: tests that use
 * it show how the adapter behaves, never what the sandbox enforces. That is proven
 * against the real VM in worker/test/exec.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const IMAGE_ID = `sha256:${'a'.repeat(64)}`;

/** One frame of Docker's multiplexed output. */
export function frame(stream, data) {
  const body = Buffer.from(data);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

/** Read the job the adapter sent, as the runner would. */
function readJob(input) {
  const end = input.indexOf(0x0a);
  if (end < 0) return null;
  const [magic, mode, nonce, cpuMs, wallMs, memoryKb, processes, outputBytes, a, b] = input
    .subarray(0, end)
    .toString()
    .split(' ');
  const total = end + 1 + Number(a) + Number(b);
  if (input.length < total) return null;
  return {
    magic,
    mode,
    nonce,
    cpuMs: Number(cpuMs),
    wallMs: Number(wallMs),
    memoryKb: Number(memoryKb),
    processes: Number(processes),
    outputBytes: Number(outputBytes),
    first: input.subarray(end + 1, end + 1 + Number(a)),
    second: input.subarray(end + 1 + Number(a), total),
  };
}

export const report = (over = {}) => ({
  v: 1,
  exit: 0,
  signal: null,
  killed: null,
  cpuMs: 3,
  wallMs: 5,
  peakKb: 1000,
  binaryBytes: 0,
  truncated: false,
  onDevice: false,
  ...over,
});

/** The program of a container that finishes properly. */
export const succeeds =
  ({ stdout = '', messages = '', result = {}, exitCode = 0 } = {}) =>
  (job) => ({
    frames: [
      ...(stdout.length ? [frame(1, stdout)] : []),
      frame(2, `${messages}\n${job.nonce} ${JSON.stringify(report(result))}\n`),
    ],
    exitCode,
  });

/**
 * @param {object} [behaviour] change any of it while a test runs
 * @param {(job: object) => { frames?: Buffer[], exitCode?: number, oom?: boolean,
 *   hang?: boolean }} behaviour.program what a started container does with its input
 */
export async function startFakeDocker(behaviour = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'pw-'));
  const socketPath = join(folder, 'docker.sock');
  const state = {
    program: succeeds(),
    info: {
      Labels: ['io.proofwork.sandbox-vm=1'],
      Runtimes: { runsc: {}, runc: {} },
      ServerVersion: 'fake',
    },
    image: { Id: IMAGE_ID },
    fail: {}, // operation → status
    silent: new Set(), // operations that never answer
    ...behaviour,
  };
  const calls = [];
  const containers = new Map();
  const sockets = new Set();

  const find = (key) => containers.get(key) ?? [...containers.values()].find((c) => c.name === key);

  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };

  function route(method, path) {
    if (path === '/info') return ['info'];
    if (path.startsWith('/images/')) return ['image'];
    if (path === '/containers/create') return ['create'];
    if (path === '/containers/json') return ['list'];
    const match = path.match(/^\/containers\/([^/]+)(?:\/(\w+))?$/);
    if (!match) return ['unknown'];
    if (method === 'DELETE') return ['remove', match[1]];
    return [match[2] === 'json' ? 'inspect' : match[2], match[1]];
  }

  /** Let the container act once it is started and has all its input. */
  function act(container) {
    if (!container.started || container.done) return;
    const job = readJob(container.input);
    if (!job) return;
    container.job = job;
    const outcome = state.program(job);
    if (outcome.hang) return;
    container.done = true;
    container.state = { ExitCode: outcome.exitCode ?? 0, OOMKilled: outcome.oom === true };
    for (const part of outcome.frames ?? []) container.socket?.write(part);
    container.socket?.end();
    container.waiting?.end(JSON.stringify({ StatusCode: container.state.ExitCode }));
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://docker');
    const [operation, key] = route(req.method, url.pathname.replace(/^\/v[\d.]+/, ''));
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
      calls.push({ operation, key, body, query: url.searchParams });
      if (state.silent.has(operation)) return;
      if (state.fail[operation]) {
        return json(res, state.fail[operation], { message: 'DAEMON-DETAIL /var/lib/docker' });
      }
      if (operation === 'info') return json(res, 200, state.info);
      if (operation === 'image') {
        return state.image ? json(res, 200, state.image) : json(res, 404, {});
      }
      if (operation === 'create') {
        const id = randomBytes(16).toString('hex');
        const name = url.searchParams.get('name');
        containers.set(id, { id, name, spec: body, input: Buffer.alloc(0), state: {} });
        return json(res, 201, { Id: id });
      }
      if (operation === 'list') {
        return json(
          res,
          200,
          state.listed ??
            [...containers.values()].map((c) => ({ Id: c.id, Labels: c.spec.Labels })),
        );
      }
      const container = find(key);
      if (operation === 'remove') {
        if (!container && !state.listed) return json(res, 404, {});
        if (container) containers.delete(container.id);
        return json(res, 204);
      }
      if (!container) return json(res, 404, {});
      if (operation === 'wait') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.flushHeaders();
        container.waiting = res;
        return;
      }
      if (operation === 'start') {
        container.started = true;
        json(res, 204);
        return act(container);
      }
      if (operation === 'inspect') return json(res, 200, { State: container.state });
      return json(res, 404, {});
    });
  });

  server.on('upgrade', (req, socket) => {
    const [, key] = req.url.match(/containers\/([^/]+)\/attach/) ?? [];
    calls.push({ operation: 'attach', key });
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    if (state.fail.attach) {
      return socket.end(`HTTP/1.1 ${state.fail.attach} No\r\nContent-Length: 0\r\n\r\n`);
    }
    const container = find(key);
    socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
    container.socket = socket;
    socket.on('data', (chunk) => {
      container.input = Buffer.concat([container.input, chunk]);
      act(container);
    });
  });

  await new Promise((resolve) => server.listen(socketPath, resolve));

  return {
    socketPath,
    state,
    calls,
    containers,
    operations: () => calls.map((c) => c.operation),
    async stop() {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(folder, { recursive: true, force: true });
    },
  };
}
