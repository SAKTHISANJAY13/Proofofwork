/**
 * The evaluator against a real database and a **scripted executor**: what it loads,
 * what it stores and when it refuses. Nothing is compiled or run here;
 * worker/test/exec grades real programs.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChallengeTestCase, Evaluation, Submission } from '@proofwork/shared/models';
import { claimSubmission, releaseExpiredLeases } from '@proofwork/shared/submissions';
import {
  SOURCE_MARKER,
  clearAll,
  connectTestDb,
  createTestClock,
  createVersion,
  disconnectTestDb,
  recordingLogger,
  stored,
  submissionFor,
} from '../test/db.js';
import { createEvaluator } from './evaluator.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearAll);

const TESTS = [
  { visibility: 'HIDDEN', input: 'HIDDEN-INPUT-1', expectedOutput: 'HIDDEN-EXPECTED-1' },
  { visibility: 'PUBLIC', input: 'public 1', expectedOutput: 'yes' },
  { visibility: 'HIDDEN', input: 'HIDDEN-INPUT-2', expectedOutput: 'HIDDEN-EXPECTED-2' },
];

const answer = (stdout, over = {}) => ({
  verdict: null,
  cpuTimeMs: 5,
  wallTimeMs: 6,
  memoryKb: 2000,
  stdout: Buffer.from(stdout),
  ...over,
});
const right = (input) => answer(TESTS.find((t) => t.input === input).expectedOutput);

function scripted({ compiled = { compiled: true, binary: Buffer.from('BIN') }, run = right } = {}) {
  return {
    engine: { compiler: 'g++ (scripted)', imageId: 'sha256:s', runtime: 'runsc' },
    compile: vi.fn(async () => compiled),
    run: vi.fn(async ({ input }) => run(String(input))),
  };
}

async function setup({ executor = scripted(), version: versionOver, ...options } = {}) {
  const clock = createTestClock(Date.parse('2026-05-01T10:00:00Z'));
  const version = await createVersion({ tests: TESTS, ...versionOver });
  const doc = await submissionFor(version, { now: clock.now() });
  const { submission, token } = await claimSubmission(doc._id, {
    workerId: 'w',
    now: clock.now(),
  });
  const { logger, lines } = recordingLogger();
  const evaluate = createEvaluator({ executor, clock, workerId: 'worker-1', logger, ...options });
  const grade = (signal = new AbortController().signal) => evaluate({ submission, token, signal });
  return { clock, version, doc, token, executor, lines, grade };
}

const only = () => Evaluation.findOne().lean();

describe('grading', () => {
  it('accepts a program that passes every test, and records how', async () => {
    const { grade, doc, version, executor, clock } = await setup();
    await grade();

    expect(await stored(doc._id)).toMatchObject({ state: 'COMPLETED', verdict: 'ACCEPTED' });
    const evaluation = await only();
    expect(evaluation).toMatchObject({
      verdict: 'ACCEPTED',
      testsPassed: 3,
      testsTotal: 3,
      score: 100,
      maxCpuTimeMs: 5,
      maxWallTimeMs: 6,
      maxMemoryKb: 2000,
      compileOutput: null,
      runtimeError: null,
      firstFailure: null,
      engine: {
        evaluatorVersion: 1,
        comparison: 'v1',
        compiler: 'g++ (scripted)',
        imageId: 'sha256:s',
        runtime: 'runsc',
        workerId: 'worker-1',
      },
      startedAt: clock.now(),
      finishedAt: clock.now(),
    });
    expect(evaluation.tests.map((t) => String(t.testCaseId))).toEqual(
      version.tests.map((t) => String(t.testCaseId)),
    );
    // The source it compiled is the stored one, byte for byte.
    const { sourceCode } = await Submission.findById(doc._id).select('+sourceCode').lean();
    expect(String(executor.compile.mock.calls[0][0])).toBe(sourceCode);
    expect(executor.run.mock.calls[0][0].limits).toMatchObject({
      timeLimitMs: 1000,
      memoryLimitMb: 256,
    });
  });

  it('keeps output only for public tests, and no test data at all', async () => {
    const { grade } = await setup({
      executor: scripted({ run: (input) => answer(`printed for ${input}`) }),
    });
    await grade();
    const evaluation = await only();
    expect(evaluation.tests.map((t) => t.outputPreview)).toEqual([
      null,
      'printed for public 1',
      null,
    ]);
    expect(JSON.stringify(evaluation)).not.toMatch(/HIDDEN-INPUT|HIDDEN-EXPECTED/);
  });

  it('counts what passed and names the first failure', async () => {
    const { grade, doc } = await setup({
      executor: scripted({
        run: (input) => (input === 'HIDDEN-INPUT-2' ? answer('nope') : right(input)),
      }),
    });
    await grade();
    expect(await stored(doc._id)).toMatchObject({ verdict: 'WRONG_ANSWER' });
    expect(await only()).toMatchObject({
      verdict: 'WRONG_ANSWER',
      testsPassed: 2,
      score: 66,
      firstFailure: { visibility: 'HIDDEN', verdict: 'WRONG_ANSWER' },
    });
  });

  const crash = () =>
    answer('partial', { verdict: 'RUNTIME_ERROR', runtimeError: { signal: null, exitCode: 73 } });

  it('keeps how a program crashed on a public test', async () => {
    const { grade } = await setup({ executor: scripted({ run: () => crash() }) });
    await grade();
    expect(await only()).toMatchObject({
      verdict: 'RUNTIME_ERROR',
      runtimeError: { exitCode: 73, signal: null },
      firstFailure: { visibility: 'PUBLIC' },
    });
  });

  it('keeps nothing a program chose to say about a hidden test', async () => {
    const { grade } = await setup({
      executor: scripted({
        run: (input) => (input.startsWith('HIDDEN') ? crash() : right(input)),
      }),
    });
    await grade();
    const evaluation = await only();
    expect(evaluation).toMatchObject({ verdict: 'RUNTIME_ERROR', runtimeError: null });
    expect(JSON.stringify(evaluation)).not.toMatch(/exitCode|partial/);
  });

  it('stores a compilation error without running anything', async () => {
    const executor = scripted({
      compiled: { compiled: false, diagnostics: 'main.cpp:1:1: error: x' },
    });
    const { grade, doc } = await setup({ executor });
    await grade();
    expect(executor.run).not.toHaveBeenCalled();
    expect(await stored(doc._id)).toMatchObject({
      state: 'COMPLETED',
      verdict: 'COMPILATION_ERROR',
    });
    expect(await only()).toMatchObject({
      testsPassed: 0,
      testsTotal: 3,
      score: 0,
      compileOutput: 'main.cpp:1:1: error: x',
      firstFailure: null,
      maxCpuTimeMs: null,
      tests: [{ verdict: null }, { verdict: null }, { verdict: null }],
    });
  });

  it('judges by the version submitted against, not a later one', async () => {
    const { grade, version, executor } = await setup();
    await createVersion({
      challengeId: version.challengeId,
      number: 2,
      limits: { timeLimitMs: 5000, memoryLimitMb: 512 },
      tests: [{ visibility: 'PUBLIC', input: 'new', expectedOutput: 'new' }],
    });
    await grade();
    expect(executor.run).toHaveBeenCalledTimes(3);
    expect(await only()).toMatchObject({ versionNumber: 1, testsTotal: 3 });
  });

  it('logs ids, the verdict and counts, and nothing else', async () => {
    const { grade, lines, doc } = await setup({
      executor: scripted({ run: () => answer('PROGRAM-OUTPUT') }),
    });
    await grade();
    const logs = lines.join('');
    expect(logs).toContain(String(doc._id));
    expect(logs).not.toMatch(
      new RegExp(`${SOURCE_MARKER}|HIDDEN-|PROGRAM-OUTPUT|sourceCode|expectedOutput`),
    );
  });
});

describe('when nothing may be stored', () => {
  const nothingStored = async (doc) => {
    expect(await Evaluation.countDocuments()).toBe(0);
    expect(await stored(doc._id)).toMatchObject({ verdict: null });
  };

  it.each([
    ['a version that isn’t validated', { version: { validatedAt: null } }],
    ['a draft version', { version: { state: 'DRAFT' } }],
  ])('throws for %s', async (_name, options) => {
    const { grade, doc, executor } = await setup(options);
    await expect(grade()).rejects.toThrow('can’t be graded');
    expect(executor.compile).not.toHaveBeenCalled();
    await nothingStored(doc);
  });

  it('throws when a test’s data is missing, judging none', async () => {
    const { grade, doc, version, executor } = await setup();
    await ChallengeTestCase.collection.deleteOne({ _id: version.tests[2].testCaseId });
    await expect(grade()).rejects.toThrow('incomplete');
    expect(executor.run).not.toHaveBeenCalled();
    await nothingStored(doc);
  });

  it.each([
    ['compiling', 'compile'],
    ['running', 'run'],
  ])('throws when the platform fails while %s', async (_name, method) => {
    const executor = scripted();
    executor[method] = vi.fn(async () => {
      throw new Error('sandbox away');
    });
    const { grade, doc } = await setup({ executor });
    await expect(grade()).rejects.toThrow('sandbox away');
    await nothingStored(doc);
  });

  it('stores nothing, with no verdict, past the deadline', async () => {
    const executor = scripted();
    executor.run = vi.fn(
      (_job, { signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
    );
    const { grade, doc } = await setup({ executor, deadlineMs: 100 });
    await expect(grade()).rejects.toThrow(/timeout/i);
    await nothingStored(doc);
  });

  it('stores nothing if told to stop after the last test', async () => {
    const controller = new AbortController();
    let runs = 0;
    const executor = scripted({
      run: (input) => {
        runs += 1;
        if (runs === TESTS.length) controller.abort(new Error('SHUTDOWN'));
        return right(input);
      },
    });
    const { grade, doc } = await setup({ executor });
    await expect(grade(controller.signal)).rejects.toThrow('SHUTDOWN');
    await nothingStored(doc);
  });

  it('does no work if the claim is already gone', async () => {
    const { grade, doc, clock, executor } = await setup();
    clock.advance(200_000);
    await releaseExpiredLeases({ now: clock.now() });
    await grade();
    expect(executor.compile).not.toHaveBeenCalled();
    await nothingStored(doc);
  });

  it('discards a result that arrives after another worker took over', async () => {
    let takeOver;
    const executor = scripted({
      run: async (input) => {
        await takeOver?.();
        takeOver = null;
        return right(input);
      },
    });
    const { grade, doc, clock, lines } = await setup({ executor });
    takeOver = async () => {
      clock.advance(200_000);
      await releaseExpiredLeases({ now: clock.now() });
      await claimSubmission(doc._id, { workerId: 'other', now: clock.now() });
    };
    await grade();
    await nothingStored(doc);
    expect(await stored(doc._id)).toMatchObject({
      state: 'PROCESSING',
      lease: { workerId: 'other' },
    });
    expect(lines.join('')).toContain('discarded');
  });

  it('brings nothing back for a submission deleted while it was graded', async () => {
    const executor = scripted({
      run: async (input) => {
        await Submission.deleteMany({});
        return right(input);
      },
    });
    const { grade } = await setup({ executor });
    await grade();
    expect(await Submission.countDocuments()).toBe(0);
    expect(await Evaluation.countDocuments()).toBe(0);
  });
});
