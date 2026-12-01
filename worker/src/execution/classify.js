/**
 * What a sandbox result means. Pure functions: facts in, classification out.
 *
 * Three kinds of answer:
 *   RESULT        something is known about the submission
 *   MEMORY_DEATH  the container was killed, apparently for memory, before anything
 *                 could measure it; the step is run again to find out (P8-9)
 *   PLATFORM      the platform failed: never held against the student
 */
import { VERDICT } from '@proofwork/shared/constants';
import { COMPILE_LIMITS } from './limits.js';

export const KIND = Object.freeze({
  RESULT: 'RESULT',
  MEMORY_DEATH: 'MEMORY_DEATH',
  PLATFORM: 'PLATFORM',
});

/** Why a compilation failed, when the compiler itself can't say. */
export const COMPILE_REASONS = Object.freeze({
  ERRORS: 'ERRORS',
  MEMORY: 'MEMORY',
  TIME: 'TIME',
  TOO_LARGE: 'TOO_LARGE',
  DEVICE: 'DEVICE',
});

const SIGXCPU = 24;
const ENOMEM = 12;
const KILLED = 137; // 128 + SIGKILL

const platform = (reason) => ({ kind: KIND.PLATFORM, reason });
const result = (fields) => ({ kind: KIND.RESULT, ...fields });

/** With no report, only a SIGKILL from outside the program is memory's mark. */
const withoutReport = ({ exitCode, oomKilled }) =>
  oomKilled || exitCode === KILLED
    ? { kind: KIND.MEMORY_DEATH }
    : platform('the runner didn’t report');

/**
 * @param {object} sandboxResult what `sandbox.run` returned for a compile
 * @returns {{ kind: 'RESULT', compiled: boolean, binary?: Buffer, reason?: string,
 *   messages?: Buffer } | { kind: 'MEMORY_DEATH' } | { kind: 'PLATFORM', reason: string }}
 */
export function classifyCompile(sandboxResult) {
  const { report, stdout, messages } = sandboxResult;
  if (!report) return withoutReport(sandboxResult);
  if (report.error) return platform(`runner: ${report.error}`);

  const failed = (reason) => result({ compiled: false, reason, messages });
  if (report.killed === 'memory') return failed(COMPILE_REASONS.MEMORY);
  if (report.killed === 'cpu' || report.signal === SIGXCPU) return failed(COMPILE_REASONS.TIME);
  // Waiting for a device the source named, which never ends.
  if (report.killed === 'wall' && report.onDevice) return failed(COMPILE_REASONS.DEVICE);
  // Out of wall time without using its CPU time: the compiler was held up.
  if (report.killed) return platform(`compiler stopped: ${report.killed}`);
  if (report.exit !== 0) {
    // Also the compiler's own crashes: the code provokes those.
    const tooLarge = messages.includes('File size limit exceeded');
    return failed(tooLarge ? COMPILE_REASONS.TOO_LARGE : COMPILE_REASONS.ERRORS);
  }
  if (report.binaryBytes > COMPILE_LIMITS.binaryBytes) return failed(COMPILE_REASONS.TOO_LARGE);
  if (report.binaryBytes === 0 || stdout.length !== report.binaryBytes) {
    return platform('the compiled program didn’t arrive');
  }
  return result({ compiled: true, binary: stdout });
}

/**
 * One run on one input. Precedence: memory, time, output, crash; if none applies the
 * program finished and its output is to be compared (`verdict` null).
 *
 * @param {object} sandboxResult what `sandbox.run` returned
 * @param {{ timeLimitMs: number, memoryLimitMb: number }} limits
 */
export function classifyRun(sandboxResult, { timeLimitMs, memoryLimitMb }) {
  const { report, stdout } = sandboxResult;
  if (!report) return withoutReport(sandboxResult);
  if (report.error) {
    // The program couldn't even be loaded for want of memory.
    if (report.error === 'exec' && report.errno === ENOMEM) {
      return result({
        verdict: VERDICT.MEMORY_LIMIT_EXCEEDED,
        cpuTimeMs: null,
        wallTimeMs: null,
        memoryKb: null,
      });
    }
    return platform(`runner: ${report.error}`);
  }

  const measured = (verdict, extra) =>
    result({
      verdict,
      cpuTimeMs: report.cpuMs,
      wallTimeMs: report.wallMs,
      memoryKb: report.peakKb,
      stdout,
      ...extra,
    });

  if (report.killed === 'memory' || report.peakKb > memoryLimitMb * 1024) {
    return measured(VERDICT.MEMORY_LIMIT_EXCEEDED);
  }
  if (
    report.killed === 'cpu' ||
    report.killed === 'wall' ||
    report.signal === SIGXCPU ||
    report.cpuMs > timeLimitMs
  ) {
    return measured(VERDICT.TIME_LIMIT_EXCEEDED);
  }
  if (report.killed === 'output' || report.truncated) {
    return measured(VERDICT.WRONG_ANSWER, { note: 'OUTPUT_LIMIT' });
  }
  if (report.signal !== null || report.exit !== 0) {
    return measured(VERDICT.RUNTIME_ERROR, {
      runtimeError: { signal: report.signal, exitCode: report.exit },
    });
  }
  return measured(null);
}
