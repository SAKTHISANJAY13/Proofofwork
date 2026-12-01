import http from 'node:http';
import { SANDBOX_ERRORS, SandboxError } from './errors.js';

/** The oldest API version that has everything used here (Docker 26). */
const API = '/v1.45';
const RESPONSE_BYTES_MAX = 1024 * 1024;

const unavailable = (operation, cause) =>
  new SandboxError(SANDBOX_ERRORS.UNAVAILABLE, `Docker didn’t answer: ${operation}`, { cause });

const refused = (operation, status) =>
  new SandboxError(SANDBOX_ERRORS.REFUSED, `Docker refused: ${operation} (${status})`, { status });

/**
 * The few Docker Engine API calls the sandbox needs, over the sandbox VM's socket.
 * No process is started and no shell is involved: this is HTTP on a Unix socket.
 *
 * Only `worker/src/sandbox/` may use this (checked by noExecution.test.js).
 *
 * @param {object} options
 * @param {string} options.socketPath
 * @param {number} [options.timeoutMs] for every call but waiting and attaching
 */
export function createEngine({ socketPath, timeoutMs = 15_000 }) {
  /**
   * @returns {Promise<{ status: number, body: any }>} `body` is parsed JSON or null
   * @throws {SandboxError} unless the status is one of `expect`
   */
  function call(
    operation,
    method,
    path,
    { body, signal, expect, timeout = timeoutMs, onResponse },
  ) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const limits = [signal, timeout ? AbortSignal.timeout(timeout) : null].filter(Boolean);
      const request = http.request({
        socketPath,
        method,
        path: `${API}${path}`,
        agent: false,
        ...(limits.length > 0 && { signal: AbortSignal.any(limits) }),
        headers: {
          Host: 'docker',
          ...(payload && {
            'Content-Type': 'application/json',
            'Content-Length': payload.length,
          }),
        },
      });
      const failed = (cause) =>
        reject(signal?.aborted ? signal.reason : unavailable(operation, cause));
      request.on('error', failed);
      request.on('response', (response) => {
        onResponse?.(response.statusCode);
        const chunks = [];
        let size = 0;
        response.on('error', failed);
        response.on('aborted', () => failed());
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > RESPONSE_BYTES_MAX) request.destroy(new Error('response too large'));
          else chunks.push(chunk);
        });
        response.on('end', () => {
          const status = response.statusCode;
          if (!expect.includes(status)) return reject(refused(operation, status));
          const text = Buffer.concat(chunks).toString('utf8');
          if (!text) return resolve({ status, body: null });
          try {
            resolve({ status, body: JSON.parse(text) });
          } catch {
            resolve({ status, body: null }); // a few answers are plain text
          }
        });
      });
      request.end(payload ?? undefined);
    });
  }

  const containerPath = (id) => `/containers/${encodeURIComponent(id)}`;

  return {
    async info({ signal } = {}) {
      return (await call('info', 'GET', '/info', { signal, expect: [200] })).body;
    },

    /** @returns {Promise<object | null>} null if the daemon has no such image */
    async inspectImage(id, { signal } = {}) {
      const { status, body } = await call(
        'inspect image',
        'GET',
        `/images/${encodeURIComponent(id)}/json`,
        { signal, expect: [200, 404] },
      );
      return status === 200 ? body : null;
    },

    async createContainer(name, spec, { signal } = {}) {
      const path = `/containers/create?name=${encodeURIComponent(name)}`;
      const options = { body: spec, signal, expect: [201] };
      return (await call('create container', 'POST', path, options)).body.Id;
    },

    async startContainer(id, { signal } = {}) {
      await call('start container', 'POST', `${containerPath(id)}/start`, {
        signal,
        expect: [204],
      });
    },

    /**
     * Ask to be told when the container next stops. Start it only after `registered`
     * resolves, or the stop can be missed.
     * @returns {{ registered: Promise<void>, stopped: Promise<object> }}
     */
    waitContainer(id, { signal } = {}) {
      const path = `${containerPath(id)}/wait?condition=next-exit`;
      let heard;
      const headers = new Promise((resolve) => (heard = resolve));
      const stopped = call('wait', 'POST', path, {
        signal,
        expect: [200],
        timeout: 0, // bounded by the caller's signal
        onResponse: heard,
      }).then(({ body }) => body);
      // Rejects if the request fails before any answer.
      const registered = Promise.race([headers, stopped]).then(() => {});
      return { registered, stopped };
    },

    async inspectContainer(id, { signal } = {}) {
      const path = `${containerPath(id)}/json`;
      return (await call('inspect container', 'GET', path, { signal, expect: [200] })).body;
    },

    /** Kill and delete. Fine if it is already gone, or being deleted. */
    async removeContainer(id) {
      await call('remove container', 'DELETE', `${containerPath(id)}?force=1&v=1`, {
        expect: [204, 404, 409],
      });
    },

    /** Every container, running or not, that carries the label. */
    async listContainers(label) {
      const filters = encodeURIComponent(JSON.stringify({ label: [label] }));
      const path = `/containers/json?all=1&filters=${filters}`;
      return (await call('list containers', 'GET', path, { expect: [200] })).body;
    },

    /**
     * Take over a connection to a container's input and output.
     * @returns {Promise<{ socket: import('node:net').Socket, head: Buffer }>}
     */
    attach(id, { signal } = {}) {
      return new Promise((resolve, reject) => {
        const limit = AbortSignal.timeout(timeoutMs);
        const waiting = new AbortController();
        const stop = () => waiting.abort();
        signal?.addEventListener('abort', stop, { once: true });
        limit.addEventListener('abort', stop, { once: true });
        const done = () => {
          signal?.removeEventListener('abort', stop);
          limit.removeEventListener('abort', stop);
        };
        const request = http.request({
          socketPath,
          method: 'POST',
          path: `${API}${containerPath(id)}/attach?stream=1&stdin=1&stdout=1&stderr=1`,
          agent: false,
          signal: waiting.signal,
          headers: { Host: 'docker', Connection: 'Upgrade', Upgrade: 'tcp' },
        });
        request.on('error', (cause) => {
          done();
          reject(signal?.aborted ? signal.reason : unavailable('attach', cause));
        });
        request.on('response', (response) => {
          done();
          response.resume();
          reject(refused('attach', response.statusCode));
        });
        request.on('upgrade', (_response, socket, head) => {
          done();
          resolve({ socket, head });
        });
        request.end();
      });
    },
  };
}
