/** Each limit, enforced against a program that exceeds it. Real gVisor. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attacks, containersLeft, realSandbox } from './sandbox.js';

let run;
beforeAll(async () => {
  run = attacks((await realSandbox()).executor);
});
afterAll(async () => expect(await containersLeft()).toBe(0));

const use = (input, limits) => run('resources', input, limits);

describe('time', () => {
  it('stops a program that spins, at its CPU limit', async () => {
    const result = await use('spin', { timeLimitMs: 500 });
    expect(result.verdict).toBe('TIME_LIMIT_EXCEEDED');
    expect(result.cpuTimeMs).toBeGreaterThanOrEqual(480);
    expect(result.cpuTimeMs).toBeLessThan(800);
    expect(result.wallTimeMs).toBeLessThan(1500);
  });

  it('stops a program that waits, at the wall limit', async () => {
    const result = await use('sleep', { timeLimitMs: 500 });
    expect(result.verdict).toBe('TIME_LIMIT_EXCEEDED');
    expect(result.cpuTimeMs).toBeLessThan(100);
    expect(result.wallTimeMs).toBeGreaterThanOrEqual(2000); // 2 × 500 + 1000
    expect(result.wallTimeMs).toBeLessThan(2600);
  });

  it('counts the time of all the program’s processes together', async () => {
    const result = await use('parallel', { timeLimitMs: 800 });
    expect(result.verdict).toBe('TIME_LIMIT_EXCEEDED');
    expect(result.cpuTimeMs).toBeLessThan(1200);
  });

  it('measures the same work consistently', async () => {
    const times = [];
    for (let i = 0; i < 5; i += 1) {
      const result = await use('work 300', { timeLimitMs: 5000 });
      expect(result.verdict).toBeNull();
      // On one CPU, a busy program's time is close to the time that passed.
      expect(result.cpuTimeMs).toBeGreaterThan(result.wallTimeMs * 0.8);
      expect(result.cpuTimeMs).toBeLessThan(result.wallTimeMs * 1.2 + 30);
      times.push(result.cpuTimeMs);
    }
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(Math.max(...times) * 0.25);
  });
});

describe('memory', () => {
  it('lets a program use what is under its limit, and measures it', async () => {
    const result = await use('hold 200');
    expect(result.verdict).toBeNull();
    expect(result.memoryKb).toBeGreaterThan(200 * 1024);
    expect(result.memoryKb).toBeLessThan(215 * 1024);
  });

  it.each([
    ['holds a little too much', 'hold 270', 256],
    ['holds far too much at once', 'hold 2000', 256],
    ['holds too much for a small limit', 'hold 20', 16],
  ])('judges a program that %s', async (_name, input, memoryLimitMb) => {
    expect((await use(input, { memoryLimitMb })).verdict).toBe('MEMORY_LIMIT_EXCEEDED');
  });

  // The hard cases: the container can die before anything measures it (P8-9).
  const ways = ['fill', 'fill-mapped', 'fill-threads', 'fill-processes'];
  it.each(ways.flatMap((way) => [16, 256, 512].map((limit) => [way, limit])))(
    'gives the memory verdict every time for “%s” under %i MB',
    async (way, memoryLimitMb) => {
      for (let i = 0; i < 5; i += 1) {
        expect((await use(way, { memoryLimitMb, timeLimitMs: 5000 })).verdict).toBe(
          'MEMORY_LIMIT_EXCEEDED',
        );
      }
    },
  );

  it('doesn’t count workspace files as the program’s memory; the workspace bounds them', async () => {
    // A known limitation: up to 32 MiB can be kept in files beside the memory limit.
    const result = await use('workspace', { memoryLimitMb: 16 });
    expect(result).toMatchObject({ verdict: null, out: 'held\n' });
  });

  it('allows a main stack of 120 MB and no more than 128 (P8-10)', async () => {
    expect((await use('stack 120', { memoryLimitMb: 512 })).verdict).toBeNull();
    expect(await use('stack 140', { memoryLimitMb: 512 })).toMatchObject({
      verdict: 'RUNTIME_ERROR',
      runtimeError: { signal: 11 },
    });
  });
});

describe('processes and output', () => {
  it.each(['processes', 'threads'])('allows 32 %s and no more', async (kind) => {
    const result = await use(kind);
    expect(result.verdict).toBeNull();
    // The main process (or thread) is the first of the 32.
    expect(result.out).toBe('made 31\n');
  });

  it('contains a fork bomb', async () => {
    expect((await use('fork-bomb')).verdict).toBe('TIME_LIMIT_EXCEEDED');
  });

  it('stops a program that floods its output, keeping at most 4 MiB', async () => {
    const result = await use('flood');
    expect(result).toMatchObject({ verdict: 'WRONG_ANSWER', note: 'OUTPUT_LIMIT' });
    expect(result.stdout.length).toBe(4 * 1024 * 1024);
  });

  it('discards the error stream, however much is written', async () => {
    const result = await use('flood-errors', { timeLimitMs: 5000 });
    expect(result).toMatchObject({ verdict: null, out: '' });
  });

  it('ends processes the program leaves behind', async () => {
    const result = await use('left-behind');
    expect(result).toMatchObject({ verdict: null, out: 'main done\n' });
    expect(result.wallTimeMs).toBeLessThan(900);
  });
});
