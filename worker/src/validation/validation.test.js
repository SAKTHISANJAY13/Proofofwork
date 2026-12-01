/**
 * Checking published versions against a real database with a **scripted executor**.
 * worker/test/exec checks real reference solutions.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChallengeValidation, ChallengeVersion } from '@proofwork/shared/models';
import {
  clearAll,
  connectTestDb,
  createTestClock,
  createVersion,
  disconnectTestDb,
  recordingLogger,
  stored,
  submissionFor,
} from '../test/db.js';
import { createValidationProcessor } from './processor.js';
import { createValidationSweeper } from './sweeper.js';
import { createValidator } from './validator.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearAll);

const REFERENCE = { language: 'cpp17', sourceCode: '// zqREFERENCEzq\nint main() {}' };
const TESTS = [
  { visibility: 'PUBLIC', input: 'p', expectedOutput: 'right' },
  { visibility: 'HIDDEN', input: 'zqHIDDENzq', expectedOutput: 'right' },
];

const ran = (over = {}) => ({
  verdict: null,
  cpuTimeMs: 100,
  wallTimeMs: 110,
  memoryKb: 2048,
  stdout: Buffer.from('right\n'),
  ...over,
});

function scripted({
  compiled = { compiled: true, binary: Buffer.from('B') },
  run = () => ran(),
} = {}) {
  return {
    engine: { compiler: 'g++ (scripted)', imageId: 'sha256:now', runtime: 'runsc' },
    compile: vi.fn(async () => compiled),
    run: vi.fn(async ({ input }) => run(String(input))),
  };
}

async function setup({ executor = scripted(), ...versionOver } = {}) {
  const clock = createTestClock(Date.parse('2026-05-01T10:00:00Z'));
  const version = await createVersion({
    tests: TESTS,
    validatedAt: null,
    referenceSolution: REFERENCE,
    ...versionOver,
  });
  const { logger, lines } = recordingLogger();
  const validate = createValidator({ executor, clock, logger });
  const check = () => validate(String(version._id));
  return { clock, version, executor, check, validate, lines };
}

const result = () => ChallengeValidation.findOne().sort({ finishedAt: -1 }).lean();
const validatedAt = async (version) =>
  (await ChallengeVersion.findById(version._id).lean()).validatedAt;

describe('checking a version', () => {
  it('validates one whose solution passes every test, and records how', async () => {
    const { check, version, executor, clock } = await setup();
    expect(await check()).toEqual({ status: 'PASSED', validated: true });

    expect(await validatedAt(version)).toEqual(clock.now());
    expect(await result()).toMatchObject({
      challengeVersionId: version._id,
      versionNumber: 1,
      status: 'PASSED',
      reason: null,
      compileOutput: null,
      tests: [
        { visibility: 'PUBLIC', verdict: 'ACCEPTED', cpuTimeMs: 100 },
        { visibility: 'HIDDEN', verdict: 'ACCEPTED' },
      ],
      maxCpuTimeMs: 100,
      maxMemoryKb: 2048,
      slow: false,
      imageId: 'sha256:now',
      runtime: 'runsc',
      compiler: 'g++ (scripted)',
    });
    expect(String(executor.compile.mock.calls[0][0])).toBe(REFERENCE.sourceCode);
    expect(executor.run.mock.calls[0][0].limits).toMatchObject({ timeLimitMs: 1000 });
  });

  it.each([
    [500, false],
    [501, true],
  ])('calls %i ms of a 1000 ms limit slow: %s', async (cpuTimeMs, slow) => {
    const { check } = await setup({ executor: scripted({ run: () => ran({ cpuTimeMs }) }) });
    await check();
    expect(await result()).toMatchObject({ status: 'PASSED', slow });
  });

  it.each([
    ['a wrong output', ran({ stdout: Buffer.from('wrong') }), 'WRONG_ANSWER'],
    ['too slow a run', ran({ verdict: 'TIME_LIMIT_EXCEEDED' }), 'TIME_LIMIT_EXCEEDED'],
    ['a crash', ran({ verdict: 'RUNTIME_ERROR' }), 'RUNTIME_ERROR'],
  ])('fails a solution with %s on one test', async (_name, bad, verdict) => {
    const { check, version } = await setup({
      executor: scripted({ run: (input) => (input === 'p' ? ran() : bad) }),
    });
    expect(await check()).toEqual({ status: 'FAILED', validated: false });
    expect(await validatedAt(version)).toBeNull();
    expect(await result()).toMatchObject({
      reason: 'TESTS_FAILED',
      tests: [{ verdict: 'ACCEPTED' }, { verdict }],
    });
  });

  it('records why a solution didn’t compile', async () => {
    const executor = scripted({
      compiled: { compiled: false, diagnostics: 'main.cpp:1: error: x' },
    });
    const { check } = await setup({ executor });
    await check();
    expect(executor.run).not.toHaveBeenCalled();
    expect(await result()).toMatchObject({
      status: 'FAILED',
      reason: 'COMPILATION_FAILED',
      compileOutput: 'main.cpp:1: error: x',
      tests: [],
    });
  });

  it.each([
    ['none', null],
    ['an empty one', { language: 'cpp17', sourceCode: '  \n' }],
  ])('fails a version with %s', async (_name, referenceSolution) => {
    const { check, executor } = await setup({ referenceSolution });
    await check();
    expect(executor.compile).not.toHaveBeenCalled();
    expect(await result()).toMatchObject({ reason: 'NO_REFERENCE_SOLUTION' });
  });

  it('ignores drafts and versions that don’t exist', async () => {
    const { check, validate, executor } = await setup({ state: 'DRAFT' });
    expect(await check()).toBeNull();
    expect(await validate('0123456789abcdef01234567')).toBeNull();
    expect(executor.compile).not.toHaveBeenCalled();
    expect(await ChallengeValidation.countDocuments()).toBe(0);
  });

  it('records nothing when the platform fails', async () => {
    const executor = scripted({
      run: () => {
        throw new Error('sandbox away');
      },
    });
    const { check, version } = await setup({ executor });
    await expect(check()).rejects.toThrow('sandbox away');
    expect(await ChallengeValidation.countDocuments()).toBe(0);
    expect(await validatedAt(version)).toBeNull();
  });

  it('makes waiting submissions due', async () => {
    const { check, version, clock } = await setup();
    const doc = await submissionFor(version, { now: new Date('2026-04-01T00:00:00Z') });
    clock.advance(1000);
    await check();
    expect((await stored(doc._id)).dispatch.nextAttemptAt).toEqual(clock.now());
  });

  it('logs neither the solution nor test data', async () => {
    const { check, lines } = await setup();
    await check();
    expect(lines.join('')).toContain('Challenge version checked');
    expect(lines.join('')).not.toMatch(/zqREFERENCEzq|zqHIDDENzq/);
  });
});

describe('the validation job', () => {
  const job = (challengeVersionId) => ({ id: 'j', data: { challengeVersionId } });
  const id = '0123456789abcdef01234567';

  function processor(over = {}) {
    const { logger, lines } = recordingLogger();
    const deps = {
      validate: vi.fn(async () => ({ status: 'PASSED' })),
      admit: vi.fn(async () => true),
      assess: vi.fn(async () => true),
      ...over,
    };
    return { ...createValidationProcessor({ ...deps, logger }), deps, lines };
  }

  it('checks the version it names', async () => {
    const { process, deps } = processor();
    expect(await process(job(id))).toBe('checked');
    expect(deps.validate).toHaveBeenCalledWith(id, { signal: expect.any(AbortSignal) });
  });

  it.each([
    ['no data', undefined],
    ['a bad id', { challengeVersionId: 'x' }],
    ['extra data', { challengeVersionId: id, sourceCode: 'zqSECRETzq' }],
  ])('ignores a job with %s', async (_name, data) => {
    const { process, deps, lines } = processor();
    expect(await process({ id: 'j', data })).toBe('ignored');
    expect(deps.validate).not.toHaveBeenCalled();
    expect(lines.join('')).not.toContain('zqSECRETzq');
  });

  it('does nothing while the sandbox can’t be used', async () => {
    const { process, deps } = processor({ admit: async () => false });
    expect(await process(job(id))).toBe('waiting');
    expect(deps.validate).not.toHaveBeenCalled();
  });

  it('has the sandbox checked after a failure, without quoting it', async () => {
    const error = new Error('failed near zqSECRETzq');
    const { process, deps, lines } = processor({
      validate: async () => {
        throw error;
      },
    });
    expect(await process(job(id))).toBe('failed');
    expect(deps.assess).toHaveBeenCalledWith(error);
    expect(lines.join('')).not.toContain('zqSECRETzq');
  });

  it('is stopped by a shutdown', async () => {
    const validate = vi.fn(
      (_id, { signal }) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    );
    const { process, stop, deps } = processor({ validate });
    const running = process(job(id));
    await vi.waitFor(() => expect(validate).toHaveBeenCalled());
    stop();
    expect(await running).toBe('failed');
    expect(deps.assess).not.toHaveBeenCalled();
    expect(await process(job(id))).toBe('ignored');
  });
});

describe('the validation sweep', () => {
  function sweeper(imageId = 'sha256:now') {
    const delivered = [];
    const sweep = createValidationSweeper({
      imageId,
      deliver: async (id) => delivered.push(id),
      logger: recordingLogger().logger,
    });
    return { sweep, delivered };
  }
  const checked = (version, imageId, status = 'PASSED') =>
    ChallengeValidation.create({
      challengeId: version.challengeId,
      challengeVersionId: version._id,
      versionNumber: version.number,
      status,
      imageId,
      runtime: 'runsc',
      compiler: 'g++',
      finishedAt: new Date(),
    });

  it('queues published versions this image hasn’t checked, unvalidated ones first', async () => {
    const validated = await createVersion({ validatedAt: new Date() });
    const unvalidated = await createVersion({ validatedAt: null });
    await createVersion({ state: 'DRAFT', validatedAt: null });
    const { sweep, delivered } = sweeper();
    expect(await sweep()).toBe(2);
    expect(delivered).toEqual([String(unvalidated._id), String(validated._id)]);
  });

  it('leaves what it already checked, failed or not, and rechecks for a new image', async () => {
    const passed = await createVersion();
    const failed = await createVersion({ validatedAt: null });
    await checked(passed, 'sha256:now');
    await checked(failed, 'sha256:now', 'FAILED');

    expect(await sweeper().sweep()).toBe(0);
    expect(await sweeper('sha256:next').sweep()).toBe(2);
  });

  it('takes a batch at a time', async () => {
    for (let i = 0; i < 3; i += 1) await createVersion({ validatedAt: null });
    const delivered = [];
    const sweep = createValidationSweeper({
      imageId: 'sha256:now',
      deliver: async (id) => delivered.push(id),
      logger: recordingLogger().logger,
      batch: 2,
    });
    expect(await sweep()).toBe(2);
  });
});
