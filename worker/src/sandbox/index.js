/**
 * The sandbox: the only part of ProofWork that can make something run, and only
 * inside a gVisor container in the sandbox VM (docs/execution-security.md).
 *
 * It states what happened. What that means for a submission is decided outside.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  MEMORY_BYTES,
  RUNTIME,
  WORKSPACE_BYTES,
  containerSpec,
  removeExpiredContainers,
  runContainer,
} from './containers.js';
import { createEngine } from './engine.js';
import { SANDBOX_ERRORS, SandboxError } from './errors.js';
import { encodeJob, jobSchema, splitReport } from './protocol.js';

export { SANDBOX_ERRORS, SandboxError } from './errors.js';

/** The label the sandbox VM's Docker daemon carries (worker/sandbox/vm.yaml). */
export const VM_LABEL = 'io.proofwork.sandbox-vm=1';

/** What a container may add to the program's own time: creation, start, removal. */
const LIFECYCLE_MS = 20_000;
/** How long past its own limit a container is left before the sweeper removes it. */
const SWEEP_GRACE_MS = 10_000;
/** The runner's report, and its compiler messages. */
const STDERR_MAX = 128 * 1024;

const requestSchema = z.strictObject({
  ...jobSchema.shape,
  memoryBytes: z.number().int().min(MEMORY_BYTES.MIN).max(MEMORY_BYTES.MAX),
  workspaceBytes: z.number().int().min(WORKSPACE_BYTES.MIN).max(WORKSPACE_BYTES.MAX),
});

/**
 * @param {object} options
 * @param {string} options.socketPath the sandbox VM's Docker socket
 * @param {string} options.imageId the exact image to run, `sha256:…`
 * @param {{ now: () => Date }} options.clock
 * @param {object} [options.logger]
 * @param {number} [options.lifecycleMs] what a container may add to the program's time
 * @param {ReturnType<typeof createEngine>} [options.engine] for tests
 */
export function createSandbox({
  socketPath,
  imageId,
  clock,
  logger,
  lifecycleMs = LIFECYCLE_MS,
  engine,
}) {
  const docker = engine ?? createEngine({ socketPath });
  let last = Promise.resolve();

  /**
   * One container at a time, whoever asks (P8-9): the VM's memory is sized for it.
   * A caller told to stop while waiting leaves at once.
   */
  async function inTurn(signal, task) {
    const before = last;
    let finished;
    last = new Promise((resolve) => (finished = resolve));
    let stop;
    try {
      await new Promise((resolve, reject) => {
        stop = () => reject(signal.reason);
        if (signal?.aborted) stop();
        signal?.addEventListener('abort', stop, { once: true });
        before.then(resolve);
      });
      return await task();
    } finally {
      signal?.removeEventListener('abort', stop);
      // Not before the one ahead has finished, even if this caller gave up.
      before.then(finished);
    }
  }

  /**
   * Run one job in a new container.
   *
   * @param {object} request see `requestSchema`; `first` is the source or the binary
   * @returns {Promise<{
   *   report: object | null, stdout: Buffer, messages: Buffer,
   *   exitCode: number, oomKilled: boolean,
   * }>} `report` is null if the runner didn't finish
   */
  async function run(request, { signal } = {}) {
    const parsed = requestSchema.safeParse(request);
    if (!parsed.success) {
      // Zod's own message would describe the values.
      throw new SandboxError(SANDBOX_ERRORS.INVALID_JOB, 'The job is outside the allowed bounds');
    }
    return inTurn(signal, () => start(parsed.data, signal));
  }

  async function start({ memoryBytes, workspaceBytes, ...job }, signal) {
    const nonce = randomBytes(24).toString('hex');
    const timeoutMs = job.wallMs + lifecycleMs;
    const deadline = new Date(clock.now().getTime() + timeoutMs + SWEEP_GRACE_MS);

    const result = await runContainer(docker, {
      name: `pw-${randomBytes(12).toString('hex')}`,
      spec: containerSpec({ imageId, memoryBytes, workspaceBytes, deadline }),
      input: encodeJob(job, nonce),
      stdoutMax: job.outputBytes,
      stderrMax: STDERR_MAX,
      timeoutMs,
      signal,
      logger,
    });
    const { messages, report } = splitReport(result.stderr, nonce);
    return {
      report,
      messages,
      stdout: result.stdout,
      exitCode: result.exitCode,
      oomKilled: result.oomKilled,
    };
  }

  /**
   * Check that the daemon behind the socket is the sandbox VM with gVisor and holds
   * the pinned image. Says nothing about whether containers work: run one for that.
   */
  async function verify({ signal } = {}) {
    const wrong = (message) => new SandboxError(SANDBOX_ERRORS.NOT_SANDBOX, message);
    const info = await docker.info({ signal });
    if (!info?.Labels?.includes(VM_LABEL)) throw wrong('This Docker daemon is not the sandbox VM');
    if (!info.Runtimes?.[RUNTIME]) throw wrong('The sandbox VM has no gVisor runtime');
    const image = await docker.inspectImage(imageId, { signal });
    if (image?.Id !== imageId) throw wrong('The sandbox VM doesn’t have the pinned image');
    return { imageId, runtime: RUNTIME, serverVersion: info.ServerVersion };
  }

  return {
    run,
    verify,
    removeExpired: () => removeExpiredContainers(docker, { now: clock.now() }),
    imageId,
    runtime: RUNTIME,
  };
}
