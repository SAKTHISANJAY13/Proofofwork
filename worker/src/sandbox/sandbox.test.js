/**
 * The sandbox adapter against a **fake Docker daemon**. These show what the adapter
 * asks for and how it copes with failure. They run no container and prove nothing
 * about isolation: worker/test/exec does that against the real sandbox VM.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMAGE_ID, frame, report, startFakeDocker, succeeds } from '../test/fakeDocker.js';
import { createDemultiplexer, encodeJob, splitReport } from './protocol.js';
import { SANDBOX_ERRORS, SandboxError, createSandbox } from './index.js';

const MiB = 1024 * 1024;
const clock = { now: () => new Date('2026-05-01T10:00:00Z') };

let docker;
const logger = { warn: vi.fn() };

beforeEach(async () => {
  docker = await startFakeDocker();
  logger.warn.mockClear();
});
afterEach(() => docker.stop());

const sandbox = (over = {}) =>
  createSandbox({ socketPath: docker.socketPath, imageId: IMAGE_ID, clock, logger, ...over });

const request = (over = {}) => ({
  mode: 'run',
  cpuMs: 1000,
  wallMs: 3000,
  memoryKb: 256 * 1024,
  processes: 32,
  outputBytes: 1000,
  first: Buffer.from('BINARY'),
  second: Buffer.from('INPUT'),
  memoryBytes: 320 * MiB,
  workspaceBytes: 32 * MiB,
  ...over,
});

const removed = () => docker.calls.filter((c) => c.operation === 'remove');
const created = () => docker.calls.find((c) => c.operation === 'create');

describe('checking that it is the sandbox', () => {
  it('accepts the sandbox VM with gVisor and the pinned image', async () => {
    expect(await sandbox().verify()).toEqual({
      imageId: IMAGE_ID,
      runtime: 'runsc',
      serverVersion: 'fake',
    });
  });

  it.each([
    ['a daemon that isn’t the sandbox VM', { info: { Labels: [], Runtimes: { runsc: {} } } }],
    [
      'a daemon without gVisor',
      { info: { Labels: ['io.proofwork.sandbox-vm=1'], Runtimes: { runc: {} } } },
    ],
    ['a daemon without the image', { image: null }],
    ['another image under that name', { image: { Id: `sha256:${'b'.repeat(64)}` } }],
  ])('refuses %s', async (_name, behaviour) => {
    Object.assign(docker.state, behaviour);
    await expect(sandbox().verify()).rejects.toMatchObject({ code: SANDBOX_ERRORS.NOT_SANDBOX });
    expect(docker.operations()).not.toContain('create');
  });

  it('reports a daemon that isn’t there, without naming the socket', async () => {
    const lost = sandbox({ socketPath: '/nonexistent/docker.sock' });
    for (const attempt of [
      () => lost.verify(),
      () => lost.run(request()),
      () => lost.removeExpired(),
    ]) {
      const error = await attempt().catch((e) => e);
      expect(error).toBeInstanceOf(SandboxError);
      expect(error.code).toBe(SANDBOX_ERRORS.UNAVAILABLE);
      expect(error.message).not.toContain('/nonexistent');
    }
  });
});

describe('the container it asks for', () => {
  it('allows exactly this and nothing more', async () => {
    await sandbox().run(request());
    const { body, query } = created();
    expect(query.get('name')).toMatch(/^pw-[0-9a-f]{24}$/);
    expect(body).toEqual({
      Image: IMAGE_ID,
      User: '10001:10001',
      Env: [],
      WorkingDir: '/work',
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      OpenStdin: true,
      StdinOnce: true,
      Tty: false,
      NetworkDisabled: true,
      Labels: {
        'io.proofwork.sandbox': '1',
        // now + wall time + lifecycle allowance + the sweeper's grace
        'io.proofwork.deadline': '2026-05-01T10:00:33.000Z',
      },
      HostConfig: {
        Runtime: 'runsc',
        NetworkMode: 'none',
        Privileged: false,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
        ReadonlyRootfs: true,
        Tmpfs: {
          '/work': `rw,exec,nosuid,nodev,size=${32 * MiB},uid=10001,gid=10001,mode=0700`,
          '/tmp': 'ro,noexec,nosuid,nodev,size=4096',
        },
        IpcMode: 'none',
        CgroupnsMode: 'private',
        Memory: 320 * MiB,
        MemorySwap: 320 * MiB,
        NanoCpus: 1_000_000_000,
        PidsLimit: 256,
        Ulimits: [{ Name: 'core', Soft: 0, Hard: 0 }],
        LogConfig: { Type: 'none' },
        RestartPolicy: { Name: 'no' },
        AutoRemove: false,
      },
    });
  });

  it('puts nothing of the program in the request to Docker', async () => {
    await sandbox().run(
      request({ first: Buffer.from('SOURCE-MARKER'), second: Buffer.from('INPUT-MARKER') }),
    );
    expect(JSON.stringify(docker.calls.map((c) => [c.key, c.body, String(c.query)]))).not.toMatch(
      /MARKER/,
    );
  });

  it('sends the job on the container’s input, with a new secret each time', async () => {
    const jobs = [];
    docker.state.program = (job) => {
      jobs.push(job);
      return succeeds()(job);
    };
    await sandbox().run(request());
    await sandbox().run(request());
    expect(jobs[0]).toMatchObject({
      magic: 'PWR1',
      mode: 'run',
      cpuMs: 1000,
      wallMs: 3000,
      memoryKb: 262144,
      processes: 32,
      outputBytes: 1000,
    });
    expect(String(jobs[0].first)).toBe('BINARY');
    expect(String(jobs[0].second)).toBe('INPUT');
    expect(jobs[0].nonce).toMatch(/^[0-9a-f]{48}$/);
    expect(jobs[1].nonce).not.toBe(jobs[0].nonce);
  });

  it.each([
    ['an unknown mode', { mode: 'shell' }],
    ['no time limit', { wallMs: 0 }],
    ['too much time', { wallMs: 300_001 }],
    ['too much memory', { memoryBytes: 2048 * MiB }],
    ['no memory limit', { memoryBytes: 0 }],
    ['an unlimited workspace', { workspaceBytes: undefined }],
    ['text instead of bytes', { first: 'int main(){}' }],
    ['a fraction', { processes: 1.5 }],
    ['an extra setting', { privileged: true }],
  ])('starts nothing for a job with %s', async (_name, over) => {
    await expect(sandbox().run(request(over))).rejects.toMatchObject({
      code: SANDBOX_ERRORS.INVALID_JOB,
    });
    expect(docker.calls).toEqual([]);
  });
});

describe('the life of a container', () => {
  it('returns what the program printed and the runner’s report, then removes it', async () => {
    docker.state.program = succeeds({ stdout: '42\n', result: { cpuMs: 12 } });
    const result = await sandbox().run(request());
    expect(String(result.stdout)).toBe('42\n');
    expect(result).toMatchObject({ report: { exit: 0, cpuMs: 12 }, oomKilled: false });
    expect(docker.operations()).toEqual(['create', 'attach', 'wait', 'start', 'inspect', 'remove']);
    expect(removed()[0].key).toBe(created().query.get('name'));
    expect(docker.containers.size).toBe(0);
  });

  it('keeps compiler messages apart from the report', async () => {
    docker.state.program = succeeds({ messages: 'main.cpp:1: error: x', result: { exit: 1 } });
    const result = await sandbox().run(request({ mode: 'compile' }));
    expect(String(result.messages)).toBe('main.cpp:1: error: x');
    expect(result.report.exit).toBe(1);
  });

  it('has no report when the whole container was killed', async () => {
    docker.state.program = () => ({ frames: [], exitCode: 137, oom: true });
    expect(await sandbox().run(request())).toMatchObject({
      report: null,
      oomKilled: true,
      exitCode: 137,
    });
    expect(docker.containers.size).toBe(0);
  });

  it('believes no report that lacks this job’s secret', async () => {
    docker.state.program = () => ({
      frames: [frame(2, `\n${'0'.repeat(48)} ${JSON.stringify(report())}\n`)],
    });
    expect((await sandbox().run(request())).report).toBeNull();
  });

  it.each([
    ['isn’t JSON', () => 'nonsense'],
    ['has other fields', () => JSON.stringify({ ...report(), verdict: 'ACCEPTED' })],
    ['has impossible values', () => JSON.stringify(report({ cpuMs: -1 }))],
  ])('refuses a report that %s', async (_name, line) => {
    docker.state.program = (job) => ({ frames: [frame(2, `\n${job.nonce} ${line()}\n`)] });
    await expect(sandbox().run(request())).rejects.toMatchObject({
      code: SANDBOX_ERRORS.PROTOCOL,
    });
    expect(docker.containers.size).toBe(0);
  });

  it.each([
    ['more output than the job allows', frame(1, 'x'.repeat(1001))],
    ['output on a stream that doesn’t exist', frame(7, 'x')],
    ['a cut-off frame', frame(1, 'abcdef').subarray(0, 10)],
  ])('refuses %s, and removes the container', async (_name, bad) => {
    docker.state.program = () => ({ frames: [bad] });
    await expect(sandbox().run(request())).rejects.toMatchObject({
      code: SANDBOX_ERRORS.PROTOCOL,
    });
    expect(docker.containers.size).toBe(0);
  });

  it.each(['create', 'attach', 'start', 'inspect'])(
    'reports a refused %s without repeating the daemon, and still removes',
    async (operation) => {
      docker.state.fail[operation] = 500;
      const error = await sandbox()
        .run(request())
        .catch((e) => e);
      expect(error).toMatchObject({ code: SANDBOX_ERRORS.REFUSED, status: 500 });
      expect(`${error.message} ${JSON.stringify(error)}`).not.toContain('DAEMON-DETAIL');
      expect(removed()).toHaveLength(1);
      expect(docker.containers.size).toBe(0);
    },
  );

  it('reports an image the daemon doesn’t have', async () => {
    docker.state.fail.create = 404;
    await expect(sandbox().run(request())).rejects.toMatchObject({
      code: SANDBOX_ERRORS.REFUSED,
      status: 404,
    });
  });

  it('removes a container that outlives its limit', async () => {
    docker.state.program = () => ({ hang: true });
    const run = sandbox({ lifecycleMs: 100 }).run(request({ wallMs: 100 }));
    await expect(run).rejects.toMatchObject({ code: SANDBOX_ERRORS.DEADLINE });
    expect(docker.containers.size).toBe(0);
  });

  it('removes by name a container whose creation got no answer', async () => {
    docker.state.silent.add('create');
    const run = sandbox({ lifecycleMs: 100 }).run(request({ wallMs: 100 }));
    await expect(run).rejects.toMatchObject({ code: SANDBOX_ERRORS.DEADLINE });
    expect(removed().map((c) => c.key)).toEqual([created().query.get('name')]);
  });

  it('stops and removes at once when told to', async () => {
    docker.state.program = () => ({ hang: true });
    const controller = new AbortController();
    const run = sandbox().run(request(), { signal: controller.signal });
    await vi.waitFor(() => expect(docker.operations()).toContain('start'));
    const reason = new Error('SHUTDOWN');
    controller.abort(reason);
    await expect(run).rejects.toBe(reason);
    expect(docker.containers.size).toBe(0);
  });

  it('starts nothing if already told to stop', async () => {
    await expect(
      sandbox().run(request(), { signal: AbortSignal.abort(new Error('SHUTDOWN')) }),
    ).rejects.toThrow('SHUTDOWN');
    expect(docker.calls).toEqual([]);
  });

  it('keeps a result when removal fails, and says so', async () => {
    docker.state.fail.remove = 500;
    await expect(sandbox().run(request())).resolves.toMatchObject({ report: { exit: 0 } });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: SANDBOX_ERRORS.REFUSED }),
      'Could not remove a container',
    );
  });
});

describe('one container at a time', () => {
  const creates = () => docker.calls.filter((c) => c.operation === 'create').length;
  const hangOnce = () => {
    let first = true;
    docker.state.program = (job) => {
      if (!first) return succeeds()(job);
      first = false;
      return { hang: true };
    };
  };

  it('starts the next only when the one before is removed', async () => {
    const one = sandbox();
    await Promise.all([one.run(request()), one.run(request()), one.run(request())]);
    const order = docker.operations().filter((o) => o === 'create' || o === 'remove');
    expect(order).toEqual(['create', 'remove', 'create', 'remove', 'create', 'remove']);
  });

  it('lets a waiting caller leave at once, and keeps the others waiting', async () => {
    hangOnce();
    const one = sandbox();
    const holder = new AbortController();
    const quitter = new AbortController();
    const first = one.run(request(), { signal: holder.signal });
    first.catch(() => {});
    await vi.waitFor(() => expect(docker.operations()).toContain('start'));
    const second = one.run(request(), { signal: quitter.signal });
    const third = one.run(request());

    quitter.abort(new Error('QUIT'));
    await expect(second).rejects.toThrow('QUIT');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(creates()).toBe(1); // the third is still behind the first

    holder.abort(new Error('DONE'));
    await expect(first).rejects.toThrow('DONE');
    await expect(third).resolves.toMatchObject({ report: { exit: 0 } });
    expect(creates()).toBe(2);
  });

  it('carries on after a failure', async () => {
    docker.state.fail.start = 500;
    const one = sandbox();
    await expect(one.run(request())).rejects.toBeInstanceOf(SandboxError);
    delete docker.state.fail.start;
    await expect(one.run(request())).resolves.toBeDefined();
  });
});

describe('removing containers left behind', () => {
  const labels = (deadline) => ({
    'io.proofwork.sandbox': '1',
    ...(deadline && { 'io.proofwork.deadline': deadline }),
  });

  it('removes expired sandbox containers and touches nothing else', async () => {
    docker.state.listed = [
      { Id: 'expired', Labels: labels('2026-05-01T09:59:59.000Z') },
      { Id: 'due-now', Labels: labels('2026-05-01T10:00:00.000Z') },
      { Id: 'no-deadline', Labels: labels() },
      { Id: 'nonsense', Labels: labels('soon') },
      { Id: 'running', Labels: labels('2026-05-01T10:00:01.000Z') },
      // Even if the daemon ignored the filter.
      { Id: 'someone-elses', Labels: { 'com.example': '1' } },
      { Id: 'unlabelled' },
    ];
    expect(await sandbox().removeExpired()).toBe(4);
    expect(removed().map((c) => c.key)).toEqual(['expired', 'due-now', 'no-deadline', 'nonsense']);
    const [list] = docker.calls;
    expect(JSON.parse(list.query.get('filters'))).toEqual({
      label: ['io.proofwork.sandbox=1'],
    });
  });
});

describe('the protocol', () => {
  it('frames a job as one header line and two payloads', () => {
    const sent = encodeJob(
      { ...request(), memoryBytes: undefined, workspaceBytes: undefined },
      'ab12',
    );
    expect(sent.toString()).toBe('PWR1 run ab12 1000 3000 262144 32 1000 6 5\nBINARYINPUT');
  });

  it('reassembles output however the connection splits it', () => {
    const wire = Buffer.concat([frame(1, 'hello '), frame(2, 'oops'), frame(1, 'world')]);
    for (let size = 1; size <= wire.length; size += 1) {
      const output = createDemultiplexer({ stdoutMax: 11, stderrMax: 4 });
      for (let at = 0; at < wire.length; at += size) output.push(wire.subarray(at, at + size));
      const { stdout, stderr, complete } = output.finish();
      expect([String(stdout), String(stderr), complete]).toEqual(['hello world', 'oops', true]);
    }
  });

  it('takes only the last line as the report', () => {
    const nonce = 'ab12';
    const real = `\n${nonce} ${JSON.stringify(report({ exit: 3 }))}\n`;
    const stream = Buffer.from(`noise\n${nonce} {"v":1}\nmore${real}`);
    const { report: read, messages } = splitReport(stream, nonce);
    expect(read.exit).toBe(3);
    expect(String(messages)).toBe(`noise\n${nonce} {"v":1}\nmore`);
    expect(splitReport(Buffer.from(`\n${nonce} {"v":1}`), nonce).report).toBeNull(); // cut off
  });
});
