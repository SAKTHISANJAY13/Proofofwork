/**
 * Containers: the one description of what a sandbox container may do, its life from
 * creation to removal, and the removal of any that outlived their worker.
 */
import { createDemultiplexer } from './protocol.js';
import { SANDBOX_ERRORS, SandboxError } from './errors.js';

export const SANDBOX_LABEL = 'io.proofwork.sandbox';
export const DEADLINE_LABEL = 'io.proofwork.deadline';
export const RUNTIME = 'runsc';
export const SANDBOX_USER = '10001:10001';

const MiB = 1024 * 1024;
/**
 * Process ids the VM allows the whole sandbox. gVisor's own threads count here; the
 * limit on the program's processes is set inside, by the runner.
 */
const PIDS_LIMIT = 256;
/** After a container stops, how long its output may take to arrive. */
const DRAIN_MS = 5_000;

/**
 * Everything a sandbox container is allowed. Nothing in it comes from a submission:
 * the only variables are sizes chosen by the evaluator and the time it must be gone.
 */
export function containerSpec({ imageId, memoryBytes, workspaceBytes, deadline }) {
  return {
    Image: imageId,
    User: SANDBOX_USER,
    Env: [],
    WorkingDir: '/work',
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    OpenStdin: true,
    StdinOnce: true,
    Tty: false,
    NetworkDisabled: true,
    Labels: { [SANDBOX_LABEL]: '1', [DEADLINE_LABEL]: deadline.toISOString() },
    HostConfig: {
      Runtime: RUNTIME,
      NetworkMode: 'none',
      Privileged: false,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      ReadonlyRootfs: true,
      // The only places that can be written to, both in memory.
      Tmpfs: {
        '/work': `rw,exec,nosuid,nodev,size=${workspaceBytes},uid=10001,gid=10001,mode=0700`,
        '/tmp': 'ro,noexec,nosuid,nodev,size=4096',
      },
      IpcMode: 'none', // private, and no shared-memory folder
      CgroupnsMode: 'private',
      Memory: memoryBytes,
      MemorySwap: memoryBytes, // no swap
      NanoCpus: 1_000_000_000,
      PidsLimit: PIDS_LIMIT,
      Ulimits: [{ Name: 'core', Soft: 0, Hard: 0 }],
      LogConfig: { Type: 'none' }, // output is never written to disk
      RestartPolicy: { Name: 'no' },
      AutoRemove: false,
    },
  };
}

export const MEMORY_BYTES = Object.freeze({ MIN: 16 * MiB, MAX: 1024 * MiB });
export const WORKSPACE_BYTES = Object.freeze({ MIN: MiB, MAX: 256 * MiB });

/** Names and codes only, as everywhere in the worker. */
const kindOf = (err) => ({ err: err?.name ?? String(err), code: err?.code });

/**
 * Create a container, give it its input, collect its output, and remove it. It is
 * removed on every path, including failure and abort.
 *
 * @param {ReturnType<import('./engine.js').createEngine>} engine
 * @param {object} options
 * @param {string} options.name unique; chosen by the caller so that a container whose
 *   creation got no answer can still be removed
 * @param {object} options.spec from `containerSpec`
 * @param {Buffer} options.input everything written to its stdin
 * @param {number} options.stdoutMax
 * @param {number} options.stderrMax
 * @param {number} options.timeoutMs the longest it may exist
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ stdout: Buffer, stderr: Buffer, exitCode: number, oomKilled: boolean }>}
 * @throws the signal's reason, or a SandboxError
 */
export async function runContainer(
  engine,
  { name, spec, input, stdoutMax, stderrMax, timeoutMs, signal, logger },
) {
  signal?.throwIfAborted();
  const deadline = AbortSignal.timeout(timeoutMs);
  const limit = AbortSignal.any([deadline, ...(signal ? [signal] : [])]);
  const options = { signal: limit };
  let socket = null;
  let timer = null;
  const finished = new AbortController(); // ends the wait request if we leave early
  try {
    const id = await engine.createContainer(name, spec, options);
    const attached = await engine.attach(id, options);
    socket = attached.socket;

    const output = createDemultiplexer({ stdoutMax, stderrMax });
    const received = new Promise((resolve, reject) => {
      const take = (chunk) => {
        try {
          output.push(chunk);
        } catch (err) {
          socket.destroy();
          reject(err);
        }
      };
      socket.on('data', take);
      socket.once('end', resolve);
      socket.once('close', resolve);
      // A reset can follow a program that left input unread; what arrived is judged.
      socket.on('error', () => {});
      limit.addEventListener('abort', () => reject(limit.reason), { once: true });
      if (attached.head.length > 0) take(attached.head);
    });
    received.catch(() => {});

    const wait = engine.waitContainer(id, {
      signal: AbortSignal.any([limit, finished.signal]),
    });
    wait.stopped.catch(() => {});
    await wait.registered;
    await engine.startContainer(id, options);
    socket.write(input);

    // Too much output ends the wait early; otherwise the container stops by itself.
    await Promise.race([wait.stopped, received.then(() => wait.stopped)]);
    await Promise.race([
      received,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new SandboxError(SANDBOX_ERRORS.PROTOCOL, 'The output never ended')),
          DRAIN_MS,
        );
      }),
    ]);

    const { stdout, stderr, complete } = output.finish();
    if (!complete) throw new SandboxError(SANDBOX_ERRORS.PROTOCOL, 'The output was cut off');
    const { State: state } = await engine.inspectContainer(id, options);
    return { stdout, stderr, exitCode: state.ExitCode, oomKilled: state.OOMKilled === true };
  } catch (err) {
    if (signal?.aborted) throw signal.reason;
    if (deadline.aborted) {
      throw new SandboxError(SANDBOX_ERRORS.DEADLINE, 'A container outlived its time limit', {
        cause: err,
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
    finished.abort();
    socket?.destroy();
    try {
      await engine.removeContainer(name);
    } catch (err) {
      // The sweeper removes it once its deadline passes.
      logger?.warn({ container: name, ...kindOf(err) }, 'Could not remove a container');
    }
  }
}

/**
 * Remove sandbox containers whose time is over: left behind by a worker that was
 * killed, or one that couldn't remove them. Containers without the sandbox label are
 * never touched.
 *
 * @returns {Promise<number>} how many were removed
 */
export async function removeExpiredContainers(engine, { now }) {
  const containers = await engine.listContainers(`${SANDBOX_LABEL}=1`);
  let removed = 0;
  for (const container of containers) {
    if (container.Labels?.[SANDBOX_LABEL] !== '1') continue;
    // A missing or unreadable deadline counts as passed.
    if (Date.parse(container.Labels[DEADLINE_LABEL]) > now.getTime()) continue;
    await engine.removeContainer(container.Id);
    removed += 1;
  }
  return removed;
}
