/**
 * The executor with a **scripted sandbox**: how it combines results and decides to
 * run a step again. Nothing is compiled or run; worker/test/exec does that.
 */
import { describe, expect, it, vi } from 'vitest';
import { report } from '../test/fakeDocker.js';
import { SandboxError } from '../sandbox/index.js';
import { ExecutionFailure, createExecutor } from './executor.js';

const CANARY_OUTPUT = '42 201703 14.2.0\n';
const limits = { timeLimitMs: 1000, memoryLimitMb: 256 };

const answered = (over = {}, stdout = '') => ({
  report: report(over),
  stdout: Buffer.from(stdout),
  messages: Buffer.alloc(0),
  exitCode: 0,
  oomKilled: false,
});
const died = (exitCode = 137) => ({
  report: null,
  stdout: Buffer.alloc(0),
  messages: Buffer.alloc(0),
  exitCode,
  oomKilled: false,
});
const built = () => answered({ binaryBytes: 3 }, 'ELF');

/**
 * `answers` are given to the submission's jobs in order. The canary's jobs are told
 * apart by their input and answered by `canary`.
 */
function setup(answers = [], { canary = () => answered({}, CANARY_OUTPUT) } = {}) {
  const jobs = [];
  const sandbox = {
    imageId: 'sha256:image',
    runtime: 'runsc',
    verify: vi.fn(async () => ({ imageId: 'sha256:image', runtime: 'runsc' })),
    run: vi.fn(async (request) => {
      const text = String(request.first);
      if (request.mode === 'compile' && text.includes('__cplusplus')) return built();
      if (request.mode === 'run' && String(request.second) === '19 23\n') return canary();
      jobs.push(request);
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next;
    }),
  };
  return { executor: createExecutor({ sandbox }), sandbox, jobs };
}

const input = { binary: Buffer.from('ELF'), input: Buffer.from('1'), limits };
const MiB = 1024 * 1024;

describe('what it asks the sandbox for', () => {
  it('compiles with the fixed compile limits and headroom', async () => {
    const { executor, jobs } = setup([built()]);
    expect(await executor.compile(Buffer.from('int main(){}'))).toEqual({
      compiled: true,
      binary: Buffer.from('ELF'),
    });
    expect(jobs).toEqual([
      {
        mode: 'compile',
        cpuMs: 10_000,
        wallMs: 30_000,
        memoryKb: 512 * 1024,
        processes: 64,
        outputBytes: 16 * MiB,
        first: Buffer.from('int main(){}'),
        second: Buffer.alloc(0),
        memoryBytes: 768 * MiB,
        workspaceBytes: 128 * MiB,
      },
    ]);
  });

  it('runs with the version’s limits, judged below the container’s memory', async () => {
    const { executor, jobs } = setup([answered({}, 'out')]);
    await executor.run(input);
    expect(jobs[0]).toMatchObject({
      mode: 'run',
      cpuMs: 1000,
      wallMs: 3000,
      memoryKb: 256 * 1024,
      memoryBytes: 512 * MiB,
      processes: 32,
      outputBytes: 4 * MiB,
      workspaceBytes: 32 * MiB,
    });
  });

  it.each([
    [{ timeLimitMs: 0, memoryLimitMb: 256 }],
    [{ timeLimitMs: 60_000, memoryLimitMb: 256 }],
    [{ timeLimitMs: 1000, memoryLimitMb: 4096 }],
    [{ timeLimitMs: 1000 }],
  ])('refuses limits outside the published ranges: %j', async (bad) => {
    const { executor, sandbox } = setup();
    await expect(executor.run({ ...input, limits: bad })).rejects.toThrow(RangeError);
    expect(sandbox.run).not.toHaveBeenCalled();
  });
});

describe('results', () => {
  it('returns a run’s measurements and output', async () => {
    const { executor } = setup([answered({ cpuMs: 7, peakKb: 900 }, 'answer')]);
    expect(await executor.run(input)).toEqual({
      verdict: null,
      cpuTimeMs: 7,
      wallTimeMs: 5,
      memoryKb: 900,
      stdout: Buffer.from('answer'),
    });
  });

  it('returns only sanitized compiler messages', async () => {
    const failed = {
      ...answered({ exit: 1 }),
      messages: Buffer.from('/etc/passwd:1:1: error: root\nmain.cpp:1:1: error: nope'),
    };
    const { executor } = setup([failed]);
    expect(await executor.compile(Buffer.from('x'))).toEqual({
      compiled: false,
      diagnostics: 'main.cpp:1:1: error: nope',
    });
  });

  it.each([
    ['a platform result', died(1), ExecutionFailure],
    ['a sandbox error', new SandboxError('SANDBOX_UNAVAILABLE', 'gone'), SandboxError],
  ])('throws on %s, without running it again', async (_name, answer, type) => {
    const { executor, jobs } = setup([answer]);
    await expect(executor.run(input)).rejects.toBeInstanceOf(type);
    expect(jobs).toHaveLength(1);
  });
});

describe('a container killed before it could report (P8-9)', () => {
  it('runs the step once more and takes a measured excess', async () => {
    const { executor, jobs, sandbox } = setup([
      died(),
      answered({ killed: 'memory', exit: null, signal: 9, peakKb: 300_000 }),
    ]);
    expect(await executor.run(input)).toMatchObject({
      verdict: 'MEMORY_LIMIT_EXCEEDED',
      memoryKb: 300_000,
    });
    expect(jobs).toHaveLength(2);
    expect(sandbox.verify).not.toHaveBeenCalled(); // measured: nothing to doubt
  });

  it('calls two deaths memory only after checking the sandbox still works', async () => {
    const { executor, jobs, sandbox } = setup([died(), died()]);
    expect(await executor.run(input)).toEqual({
      verdict: 'MEMORY_LIMIT_EXCEEDED',
      cpuTimeMs: null,
      wallTimeMs: null,
      memoryKb: null,
    });
    expect(jobs).toHaveLength(2);
    expect(sandbox.verify).toHaveBeenCalledOnce();
  });

  it.each([
    ['dies too', () => died()],
    ['gives the wrong answer', () => answered({}, 'nonsense')],
    ['fails', () => answered({ exit: 1 }, CANARY_OUTPUT)],
    [
      'can’t be run',
      () => {
        throw new SandboxError('SANDBOX_UNAVAILABLE', 'gone');
      },
    ],
  ])('blames the platform if the check’s program %s', async (_name, canary) => {
    const { executor } = setup([died(), died()], { canary });
    await expect(executor.run(input)).rejects.toThrow();
  });

  it.each([
    ['succeeds', answered({}, 'out')],
    ['crashes', answered({ exit: null, signal: 11 })],
    ['is too slow', answered({ cpuMs: 5000 })],
    ['ends without the kill’s mark', died(1)],
  ])('blames the platform if the second run %s', async (_name, second) => {
    const { executor, jobs } = setup([died(), second]);
    await expect(executor.run(input)).rejects.toBeInstanceOf(ExecutionFailure);
    expect(jobs).toHaveLength(2);
  });

  it('applies the same rule to the compiler', async () => {
    const { executor, jobs } = setup([died(), died()]);
    expect(await executor.compile(Buffer.from('x'))).toEqual({
      compiled: false,
      diagnostics: 'The compiler ran out of memory.',
    });
    expect(jobs).toHaveLength(2);

    const other = setup([died(), built()]);
    await expect(other.executor.compile(Buffer.from('x'))).rejects.toBeInstanceOf(ExecutionFailure);
  });
});

describe('checking the sandbox', () => {
  it('verifies the daemon, then compiles once and runs every time', async () => {
    const { executor, sandbox } = setup();
    expect(await executor.check()).toMatchObject({
      imageId: 'sha256:image',
      compiler: expect.stringContaining('14.2.0'),
    });
    await executor.check();
    const modes = sandbox.run.mock.calls.map(([r]) => r.mode);
    expect(modes).toEqual(['compile', 'run', 'run']);
    expect(sandbox.verify).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['another compiler version', '42 201703 13.0.0\n'],
    ['another language standard', '42 202002 14.2.0\n'],
  ])('fails for %s', async (_name, output) => {
    const { executor } = setup([], { canary: () => answered({}, output) });
    await expect(executor.check()).rejects.toBeInstanceOf(ExecutionFailure);
  });
});
