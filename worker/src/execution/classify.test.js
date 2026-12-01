import { describe, expect, it } from 'vitest';
import { report } from '../test/fakeDocker.js';
import { KIND, classifyCompile, classifyRun } from './classify.js';

const limits = { timeLimitMs: 1000, memoryLimitMb: 256 };
const ran = (over = {}, rest = {}) => ({
  report: report(over),
  stdout: Buffer.from('out'),
  messages: Buffer.alloc(0),
  exitCode: 0,
  oomKilled: false,
  ...rest,
});
const silent = (exitCode, oomKilled = false) => ({
  report: null,
  stdout: Buffer.alloc(0),
  messages: Buffer.alloc(0),
  exitCode,
  oomKilled,
});
const runnerError = (error, errno = 0) => ({
  ...silent(1),
  report: { v: 1, error, errno },
});

describe('a run', () => {
  const verdict = (over, rest) => classifyRun(ran(over, rest), limits);

  it('that finishes within its limits is to be compared', () => {
    expect(verdict({ cpuMs: 1000, peakKb: 256 * 1024 })).toMatchObject({
      kind: KIND.RESULT,
      verdict: null,
      cpuTimeMs: 1000,
      wallTimeMs: 5,
      memoryKb: 262144,
    });
  });

  it.each([
    ['was killed for memory', { killed: 'memory', exit: null, signal: 9 }],
    ['used a kilobyte too much', { peakKb: 256 * 1024 + 1 }],
  ])('that %s exceeded the memory limit', (_name, over) => {
    expect(verdict(over).verdict).toBe('MEMORY_LIMIT_EXCEEDED');
  });

  it.each([
    ['used a millisecond too much CPU', { cpuMs: 1001 }],
    ['was stopped for CPU', { killed: 'cpu', exit: null, signal: 9 }],
    ['was stopped for wall time', { killed: 'wall', exit: null, signal: 9, cpuMs: 0 }],
    ['hit the kernel’s CPU limit', { exit: null, signal: 24 }],
  ])('that %s was too slow', (_name, over) => {
    expect(verdict(over).verdict).toBe('TIME_LIMIT_EXCEEDED');
  });

  it('that printed too much is a wrong answer, and says why', () => {
    expect(verdict({ killed: 'output', truncated: true, exit: null, signal: 9 })).toMatchObject({
      verdict: 'WRONG_ANSWER',
      note: 'OUTPUT_LIMIT',
    });
    expect(verdict({ truncated: true })).toMatchObject({ note: 'OUTPUT_LIMIT' });
  });

  it.each([
    ['crashed', { exit: null, signal: 11 }, { signal: 11, exitCode: null }],
    ['aborted', { exit: null, signal: 6 }, { signal: 6, exitCode: null }],
    ['killed itself', { exit: null, signal: 9 }, { signal: 9, exitCode: null }],
    ['wrote past the file size limit', { exit: null, signal: 25 }, { signal: 25, exitCode: null }],
    ['returned 1', { exit: 1 }, { signal: null, exitCode: 1 }],
  ])('that %s failed at run time', (_name, over, runtimeError) => {
    expect(verdict(over)).toMatchObject({ verdict: 'RUNTIME_ERROR', runtimeError });
  });

  it.each([
    [
      'memory before time',
      { killed: 'cpu', cpuMs: 9999, peakKb: 999_999, signal: 9, exit: null },
      'MEMORY_LIMIT_EXCEEDED',
    ],
    ['time before output', { cpuMs: 1001, truncated: true }, 'TIME_LIMIT_EXCEEDED'],
    ['time before a crash', { cpuMs: 1001, exit: null, signal: 11 }, 'TIME_LIMIT_EXCEEDED'],
    ['output before a crash', { truncated: true, exit: 2 }, 'WRONG_ANSWER'],
  ])('is judged by %s', (_name, over, expected) => {
    expect(verdict(over).verdict).toBe(expected);
  });

  it('that couldn’t be loaded for want of memory exceeded the memory limit', () => {
    expect(classifyRun(runnerError('exec', 12), limits).verdict).toBe('MEMORY_LIMIT_EXCEEDED');
  });

  it.each([
    ['couldn’t be started', runnerError('exec', 8)],
    ['found the runner failing', runnerError('fork', 11)],
    ['found the runner failing for memory', runnerError('create-file', 12)],
    ['ended without a report or a kill', silent(1)],
    ['ended cleanly but without a report', silent(0)],
    ['crashed the sandbox itself', silent(139)],
  ])('that %s is the platform’s failure', (_name, result) => {
    expect(classifyRun(result, limits).kind).toBe(KIND.PLATFORM);
  });

  it.each([
    ['the kill signal', silent(137)],
    ['Docker’s flag', silent(2, true)],
  ])('that ended without a report, with %s, may have run out of memory', (_name, result) => {
    expect(classifyRun(result, limits)).toEqual({ kind: KIND.MEMORY_DEATH });
  });

  it('is judged by the runner, not by Docker’s flag, when there is a report', () => {
    expect(verdict({}, { oomKilled: true, exitCode: 137 }).verdict).toBeNull();
  });
});

describe('a compilation', () => {
  const binary = Buffer.from('ELF');
  const compiled = (over = {}, rest = {}) =>
    classifyCompile(ran({ binaryBytes: 3, ...over }, { stdout: binary, ...rest }));
  const failed = (over) => compiled({ binaryBytes: 0, ...over }, { stdout: Buffer.alloc(0) });

  it('that succeeds gives the program', () => {
    expect(compiled()).toEqual({ kind: KIND.RESULT, compiled: true, binary });
  });

  it.each([
    ['reports errors', { exit: 1 }, 'ERRORS'],
    ['crashes', { exit: 4 }, 'ERRORS'],
    ['is killed by a signal', { exit: null, signal: 11 }, 'ERRORS'],
    ['uses too much memory', { killed: 'memory', exit: null, signal: 9 }, 'MEMORY'],
    ['uses too much CPU', { killed: 'cpu', exit: null, signal: 9 }, 'TIME'],
    ['hits the kernel’s CPU limit', { exit: null, signal: 24 }, 'TIME'],
  ])('that %s fails for the code', (_name, over, reason) => {
    expect(failed(over)).toMatchObject({ compiled: false, reason });
  });

  it('whose program is too large fails for the code', () => {
    expect(
      classifyCompile(
        ran({ exit: 4 }, { messages: Buffer.from('g++: File size limit exceeded signal') }),
      ),
    ).toMatchObject({ compiled: false, reason: 'TOO_LARGE' });
    expect(failed({ exit: 0, binaryBytes: 17 * 1024 * 1024 })).toMatchObject({
      reason: 'TOO_LARGE',
    });
  });

  it.each([
    ['stalls without using its CPU time', { killed: 'wall', exit: null, signal: 9 }],
    ['succeeds without a program', {}],
  ])('that %s is the platform’s failure', (_name, over) => {
    expect(failed(over).kind).toBe(KIND.PLATFORM);
  });

  it('that stalled on a device the source named fails for the code', () => {
    expect(failed({ killed: 'wall', exit: null, signal: 9, onDevice: true })).toMatchObject({
      compiled: false,
      reason: 'DEVICE',
    });
  });

  it('whose program arrived incomplete is the platform’s failure', () => {
    expect(compiled({ binaryBytes: 4 }).kind).toBe(KIND.PLATFORM);
  });

  it('that dies without a report is memory only with the kill’s mark', () => {
    expect(classifyCompile(silent(137))).toEqual({ kind: KIND.MEMORY_DEATH });
    expect(classifyCompile(silent(1)).kind).toBe(KIND.PLATFORM);
    expect(classifyCompile(runnerError('exec', 2)).kind).toBe(KIND.PLATFORM);
  });
});
