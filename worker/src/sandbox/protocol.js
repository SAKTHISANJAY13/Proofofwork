/**
 * What passes between the worker and the runner inside a container
 * (worker/sandbox/runner.c), and Docker's framing of a container's output.
 */
import { z } from 'zod';
import { SANDBOX_ERRORS, SandboxError } from './errors.js';

const broken = (message) => new SandboxError(SANDBOX_ERRORS.PROTOCOL, message);

const int = (min, max) => z.number().int().min(min).max(max);
const bytes = z.instanceof(Buffer);
const PAYLOAD_MAX = 32 * 1024 * 1024;

/** The runner's own bounds, checked here too. */
export const jobSchema = z.strictObject({
  mode: z.enum(['compile', 'run']),
  cpuMs: int(1, 120_000),
  wallMs: int(1, 300_000),
  memoryKb: int(1, 4 * 1024 * 1024),
  processes: int(1, 256),
  outputBytes: int(0, PAYLOAD_MAX),
  first: bytes.refine((b) => b.length <= PAYLOAD_MAX), // the source, or the binary
  second: bytes.refine((b) => b.length <= PAYLOAD_MAX), // a run's input
});

/** Everything the runner reads: one header line, then the two payloads. */
export function encodeJob(job, nonce) {
  const { mode, cpuMs, wallMs, memoryKb, processes, outputBytes, first, second } = job;
  const header = [
    'PWR1',
    mode,
    nonce,
    cpuMs,
    wallMs,
    memoryKb,
    processes,
    outputBytes,
    first.length,
    second.length,
  ].join(' ');
  return Buffer.concat([Buffer.from(`${header}\n`, 'ascii'), first, second]);
}

const measure = int(0, Number.MAX_SAFE_INTEGER);

const reportSchema = z.union([
  z.strictObject({ v: z.literal(1), error: z.string().max(40), errno: z.number().int() }),
  z.strictObject({
    v: z.literal(1),
    exit: int(0, 255).nullable(),
    signal: int(1, 127).nullable(),
    killed: z.enum(['wall', 'cpu', 'memory', 'output']).nullable(),
    cpuMs: measure,
    wallMs: measure,
    peakKb: measure,
    binaryBytes: measure,
    truncated: z.boolean(),
    // A compile stopped while it waited on a terminal device.
    onDevice: z.boolean(),
  }),
]);

/**
 * Split a container's error stream into the compiler's messages and the runner's
 * report, which is the last line and carries the nonce.
 *
 * @returns {{ messages: Buffer, report: object | null }} no report means the runner
 *   didn't finish, for instance because the whole container was killed
 * @throws {SandboxError} for a report that isn't one
 */
export function splitReport(stream, nonce) {
  const marker = Buffer.from(`\n${nonce} `, 'ascii');
  const at = stream.lastIndexOf(marker);
  if (at < 0 || stream.at(-1) !== 0x0a) return { messages: stream, report: null };
  const line = stream.subarray(at + marker.length, stream.length - 1).toString('utf8');
  let report;
  try {
    report = reportSchema.parse(JSON.parse(line));
  } catch {
    throw broken('The runner’s report is unreadable');
  }
  return { messages: stream.subarray(0, at), report };
}

const STDOUT = 1;
const STDERR = 2;

/**
 * Collect the two streams Docker multiplexes over an attached connection: frames of
 * 1 byte stream, 3 zero bytes, 4 bytes length, then the data. Each stream is bounded;
 * the runner keeps to those bounds, so more is a broken container.
 */
export function createDemultiplexer({ stdoutMax, stderrMax }) {
  const streams = {
    [STDOUT]: { chunks: [], size: 0, max: stdoutMax },
    [STDERR]: { chunks: [], size: 0, max: stderrMax },
  };
  let header = Buffer.alloc(0);
  let current = null;
  let remaining = 0;

  return {
    /** @param {Buffer} chunk any piece of the connection's data */
    push(chunk) {
      let data = chunk;
      while (data.length > 0) {
        if (remaining === 0) {
          const need = 8 - header.length;
          header = Buffer.concat([header, data.subarray(0, need)]);
          data = data.subarray(need);
          if (header.length < 8) return;
          current = streams[header[0]];
          if (!current || header.readUIntBE(1, 3) !== 0)
            throw broken('Unexpected container output');
          remaining = header.readUInt32BE(4);
          header = Buffer.alloc(0);
          if (current.size + remaining > current.max) throw broken('The container wrote too much');
          continue;
        }
        const part = data.subarray(0, remaining);
        current.chunks.push(part);
        current.size += part.length;
        remaining -= part.length;
        data = data.subarray(part.length);
      }
    },
    finish() {
      return {
        stdout: Buffer.concat(streams[STDOUT].chunks),
        stderr: Buffer.concat(streams[STDERR].chunks),
        complete: remaining === 0 && header.length === 0,
      };
    },
  };
}
