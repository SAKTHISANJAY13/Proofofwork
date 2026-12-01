/**
 * Compile a program and run it on inputs, in the sandbox, and say what happened.
 *
 * This knows nothing of challenges, expected outputs or submissions. A platform
 * failure is thrown, never returned as a result.
 */
import { VERDICT } from '@proofwork/shared/constants';
import { COMPILE_REASONS, KIND, classifyCompile, classifyRun } from './classify.js';
import { compileDiagnostics } from './diagnostics.js';
import { compileRequest, runRequest } from './limits.js';

export class ExecutionFailure extends Error {
  /** @param {string} reason a fixed description: nothing from the program */
  constructor(reason) {
    super(`Execution failed: ${reason}`);
    this.name = 'ExecutionFailure';
    this.code = 'EXECUTION_FAILED';
  }
}

/** What the image compiles with (worker/sandbox/Dockerfile, runner.c). */
export const COMPILER = 'GNU g++ 14.2.0 -std=c++17 -O2 -static';

/** Proves the whole path: this compiler, this standard, input and output. */
const CANARY = Object.freeze({
  source: Buffer.from(
    '#include <cstdio>\n' +
      'int main() { int a, b; if (std::scanf("%d %d", &a, &b) != 2) return 1;\n' +
      '  std::printf("%d %ld %s\\n", a + b, static_cast<long>(__cplusplus), __VERSION__); }\n',
  ),
  input: Buffer.from('19 23\n'),
  output: '42 201703 14.2.0\n',
  limits: Object.freeze({ timeLimitMs: 2000, memoryLimitMb: 64 }),
});

/**
 * @param {object} options
 * @param {ReturnType<import('../sandbox/index.js').createSandbox>} options.sandbox
 * @param {object} [options.logger]
 */
export function createExecutor({ sandbox, logger }) {
  let canaryBinary = null;

  /**
   * Run one step. If its container died apparently for memory, run it once more
   * (P8-9): measured as over the limit, or dead the same way while the sandbox still
   * works, it is the program's memory. Anything else is the platform's failure.
   */
  async function step(once, isMemoryResult, memoryResult, signal) {
    const first = await once();
    if (first.kind === KIND.RESULT) return first;
    if (first.kind === KIND.PLATFORM) throw new ExecutionFailure(first.reason);
    logger?.info('A container was killed before it could report; running the step again');
    const second = await once();
    if (second.kind === KIND.RESULT && isMemoryResult(second)) return second;
    if (second.kind === KIND.MEMORY_DEATH) {
      await check({ signal }); // throws if the sandbox is the problem
      return memoryResult;
    }
    throw new ExecutionFailure(
      second.kind === KIND.PLATFORM ? second.reason : 'a container was killed once, unexplained',
    );
  }

  /**
   * @returns {Promise<{ compiled: true, binary: Buffer }
   *   | { compiled: false, diagnostics: string }>}
   */
  async function compile(source, { signal } = {}) {
    const outcome = await step(
      async () => classifyCompile(await sandbox.run(compileRequest(source), { signal })),
      (second) => second.reason === COMPILE_REASONS.MEMORY,
      {
        kind: KIND.RESULT,
        compiled: false,
        reason: COMPILE_REASONS.MEMORY,
        messages: Buffer.alloc(0),
      },
      signal,
    );
    if (outcome.compiled) return { compiled: true, binary: outcome.binary };
    return { compiled: false, diagnostics: compileDiagnostics(outcome.messages, outcome.reason) };
  }

  /**
   * @returns {Promise<{ verdict: string | null, cpuTimeMs: number | null,
   *   wallTimeMs: number | null, memoryKb: number | null, stdout?: Buffer,
   *   note?: string, runtimeError?: object }>} a null verdict means the program
   *   finished within its limits and `stdout` is to be compared
   */
  async function run({ binary, input, limits }, { signal } = {}) {
    const request = runRequest({ binary, input, limits });
    const { kind: _kind, ...outcome } = await step(
      async () => classifyRun(await sandbox.run(request, { signal }), limits),
      (second) => second.verdict === VERDICT.MEMORY_LIMIT_EXCEEDED,
      {
        kind: KIND.RESULT,
        verdict: VERDICT.MEMORY_LIMIT_EXCEEDED,
        cpuTimeMs: null,
        wallTimeMs: null,
        memoryKb: null,
      },
      signal,
    );
    return outcome;
  }

  /**
   * Is the sandbox the right one, and does compiling and running work? Throws if not.
   * Deliberately without the second-run rule: a canary that dies is a broken sandbox.
   */
  async function check({ signal } = {}) {
    const about = await sandbox.verify({ signal });
    if (!canaryBinary) {
      const built = classifyCompile(await sandbox.run(compileRequest(CANARY.source), { signal }));
      if (!built.compiled) throw new ExecutionFailure('the test program didn’t compile');
      canaryBinary = built.binary;
    }
    const request = runRequest({
      binary: canaryBinary,
      input: CANARY.input,
      limits: CANARY.limits,
    });
    const ran = classifyRun(await sandbox.run(request, { signal }), CANARY.limits);
    if (ran.kind !== KIND.RESULT || ran.verdict !== null || String(ran.stdout) !== CANARY.output) {
      throw new ExecutionFailure('the test program didn’t run as expected');
    }
    return { ...about, compiler: COMPILER };
  }

  return {
    compile,
    run,
    check,
    /** Cheaper than `check`: is it still the right daemon, with the image? */
    verify: (options) => sandbox.verify(options),
    /** What every result records about how it was produced. */
    engine: Object.freeze({
      compiler: COMPILER,
      imageId: sandbox.imageId,
      runtime: sandbox.runtime,
    }),
  };
}
