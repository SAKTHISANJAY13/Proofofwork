/**
 * What compiling and running a submission may use (docs/execution-security.md §3,
 * decisions P8-4, P8-9, P8-10). A challenge version supplies the time and memory
 * limit of its tests; everything else is fixed here.
 */
import { CHALLENGE_LIMITS } from '@proofwork/shared/constants';

const MiB = 1024 * 1024;

/**
 * What a container has above the memory limit. The program is judged against the
 * limit; the rest lets the runner measure an overrun before the container dies.
 */
export const MEMORY_HEADROOM_MB = 256;

export const COMPILE_LIMITS = Object.freeze({
  cpuMs: 10_000,
  wallMs: 30_000,
  memoryMb: 512,
  processes: 64,
  workspaceBytes: 128 * MiB,
  binaryBytes: 16 * MiB,
});

export const RUN_LIMITS = Object.freeze({
  processes: 32,
  workspaceBytes: 32 * MiB,
  outputBytes: 4 * MiB,
  wallMs: (timeLimitMs) => 2 * timeLimitMs + 1_000,
});

export const SUBMISSION_LIMITS = Object.freeze({
  /** Program run time over all tests; later tests then fail as too slow. */
  totalRunMs: 60_000,
  /** The whole evaluation. Reaching it is the platform's failure. */
  deadlineMs: 5 * 60_000,
});

/** The sandbox request that compiles `source`. */
export const compileRequest = (source) => ({
  mode: 'compile',
  cpuMs: COMPILE_LIMITS.cpuMs,
  wallMs: COMPILE_LIMITS.wallMs,
  memoryKb: COMPILE_LIMITS.memoryMb * 1024,
  processes: COMPILE_LIMITS.processes,
  outputBytes: COMPILE_LIMITS.binaryBytes,
  first: source,
  second: Buffer.alloc(0),
  memoryBytes: (COMPILE_LIMITS.memoryMb + MEMORY_HEADROOM_MB) * MiB,
  workspaceBytes: COMPILE_LIMITS.workspaceBytes,
});

const within = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

/** The sandbox request that runs `binary` on one input. */
export function runRequest({ binary, input, limits }) {
  const { timeLimitMs, memoryLimitMb } = limits;
  // A version outside the published ranges means something is wrong with the data.
  if (
    !within(timeLimitMs, CHALLENGE_LIMITS.TIME_MS_MIN, CHALLENGE_LIMITS.TIME_MS_MAX) ||
    !within(memoryLimitMb, CHALLENGE_LIMITS.MEMORY_MB_MIN, CHALLENGE_LIMITS.MEMORY_MB_MAX)
  ) {
    throw new RangeError('The challenge limits are outside the allowed ranges');
  }
  return {
    mode: 'run',
    cpuMs: timeLimitMs,
    wallMs: RUN_LIMITS.wallMs(timeLimitMs),
    memoryKb: memoryLimitMb * 1024,
    processes: RUN_LIMITS.processes,
    outputBytes: RUN_LIMITS.outputBytes,
    first: binary,
    second: input,
    memoryBytes: (memoryLimitMb + MEMORY_HEADROOM_MB) * MiB,
    workspaceBytes: RUN_LIMITS.workspaceBytes,
  };
}
