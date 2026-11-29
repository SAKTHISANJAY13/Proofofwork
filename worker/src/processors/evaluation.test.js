import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Submission } from '@proofwork/shared/models';
import {
  claimSubmission,
  releaseExpiredLeases,
  releaseSubmission,
  renewLease,
} from '@proofwork/shared/submissions';
import {
  SOURCE_MARKER,
  clearSubmissions,
  connectTestDb,
  createSubmission,
  createTestClock,
  disconnectTestDb,
  recordingLogger,
  stored,
} from '../test/db.js';
import { fails, hangs, scriptedHandler } from '../test/handlers.js';
import { STOP_REASONS, createEvaluationProcessor } from './evaluation.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearSubmissions);
afterEach(() => vi.restoreAllMocks());

const systemClock = { now: () => new Date() };
const jobFor = (doc) => ({
  id: `submission-${doc._id}`,
  data: { submissionId: String(doc._id) },
});

function setup(handler = scriptedHandler(), options = {}) {
  const { logger, lines } = recordingLogger();
  const processor = createEvaluationProcessor({
    evaluate: handler,
    workerId: 'worker-under-test',
    clock: systemClock,
    logger,
    ...options,
  });
  return { processor, handler, lines };
}

/** Short enough to watch with real time, long enough not to flake. */
const QUICK = { leaseMs: 600, heartbeatMs: 100 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const started = (handler) => vi.waitFor(() => expect(handler.calls).toHaveLength(1));

describe('claiming', () => {
  it('can’t be built without a handler', () => {
    expect(() => createEvaluationProcessor({ evaluate: null })).toThrow(/handler is required/);
  });

  it('claims before calling the handler, which gets no source code', async () => {
    const doc = await createSubmission();
    let during;
    const handler = scriptedHandler(async () => {
      during = await stored(doc._id);
    });
    const { processor } = setup(handler);

    await processor.process(jobFor(doc));

    const [{ submission, token, signal }] = handler.calls;
    expect(during).toMatchObject({
      state: 'PROCESSING',
      claims: 1,
      lease: { token, workerId: 'worker-under-test' },
    });
    expect(String(submission._id)).toBe(String(doc._id));
    expect(submission.sourceCode).toBeUndefined();
    expect(signal.aborted).toBe(false);
  });

  it.each([
    ['no data', undefined],
    ['no id', {}],
    ['a bad id', { submissionId: 'x' }],
    ['extra data', { submissionId: '0123456789abcdef01234567', sourceCode: 'int main(){}' }],
  ])('ignores a job with %s, without logging its data', async (_name, data) => {
    const { processor, handler, lines } = setup();
    expect(await processor.process({ id: 'j', data })).toBe('ignored');
    expect(handler.calls).toEqual([]);
    expect(lines.join('')).not.toContain('int main');
  });

  it('does nothing for a deleted submission, and recreates nothing', async () => {
    const doc = await createSubmission();
    await Submission.deleteMany({});
    const { processor, handler } = setup();
    expect(await processor.process(jobFor(doc))).toBe('ignored');
    expect(handler.calls).toEqual([]);
    expect(await Submission.countDocuments()).toBe(0);
  });

  it('does nothing for one another worker holds, or one that has failed', async () => {
    const held = await createSubmission();
    await claimSubmission(held._id, { workerId: 'other', now: new Date() });
    const failed = await createSubmission();
    for (let i = 0; i < 3; i += 1) {
      const { token } = await claimSubmission(failed._id, { workerId: 'w', now: new Date() });
      await releaseSubmission(failed._id, { token, now: new Date() });
    }
    const before = [await stored(held._id), await stored(failed._id)];
    const { processor, handler } = setup();

    expect(await processor.process(jobFor(held))).toBe('ignored');
    expect(await processor.process(jobFor(failed))).toBe('ignored');

    expect(handler.calls).toEqual([]);
    expect([await stored(held._id), await stored(failed._id)]).toEqual(before);
  });

  it('runs one handler when the same job arrives many times at once', async () => {
    const doc = await createSubmission();
    const handler = scriptedHandler(() => sleep(100));
    const processors = [setup(handler).processor, setup(handler).processor];
    const results = await Promise.all(
      [0, 1, 2, 3, 4, 5].map((i) => processors[i % 2].process(jobFor(doc))),
    );
    expect(handler.calls).toHaveLength(1);
    expect(results.filter((r) => r === 'ignored')).toHaveLength(5);
    expect((await stored(doc._id)).claims).toBe(1);
  });
});

describe('when the handler doesn’t settle the submission', () => {
  it.each([
    ['throws', fails()],
    ['returns without an outcome', scriptedHandler()],
  ])('releases the claim if it %s', async (_name, handler) => {
    const doc = await createSubmission();
    const { processor } = setup(handler);
    expect(await processor.process(jobFor(doc))).toBe('QUEUED');
    expect(await stored(doc._id)).toMatchObject({
      state: 'QUEUED',
      claims: 1,
      lease: null,
      verdict: null,
    });
  });

  it('ends in INTERNAL_ERROR after the third claim, without a verdict', async () => {
    const doc = await createSubmission();
    const handler = fails();
    const { processor } = setup(handler);
    const results = [];
    for (let i = 0; i < 5; i += 1) results.push(await processor.process(jobFor(doc)));
    expect(results).toEqual(['QUEUED', 'QUEUED', 'INTERNAL_ERROR', 'ignored', 'ignored']);
    expect(handler.calls).toHaveLength(3);
    expect(await stored(doc._id)).toMatchObject({
      state: 'INTERNAL_ERROR',
      claims: 3,
      verdict: null,
      failure: { reason: 'CLAIMS_EXHAUSTED' },
    });
  });

  it('logs neither the error text nor anything about the code', async () => {
    const doc = await createSubmission();
    const { processor, lines } = setup(
      scriptedHandler(async () => {
        throw new Error(`failed near ${SOURCE_MARKER}`);
      }),
    );
    await processor.process(jobFor(doc));
    const logs = lines.join('');
    expect(logs).toContain(String(doc._id));
    expect(logs).toContain('Evaluation did not finish');
    expect(logs).not.toContain(SOURCE_MARKER);
  });

  it('reports a failed release; the lease then expires and the sweep recovers it', async () => {
    const doc = await createSubmission();
    const clock = createTestClock();
    const handler = scriptedHandler(async () => {
      vi.spyOn(Submission, 'updateOne').mockRejectedValueOnce(new Error('database away'));
    });
    const { processor } = setup(handler, { clock });

    await expect(processor.process(jobFor(doc))).rejects.toThrow('database away');

    expect((await stored(doc._id)).state).toBe('PROCESSING');
    clock.advance(121_000);
    const released = await releaseExpiredLeases({ now: clock.now() });
    expect(released.requeued).toEqual([String(doc._id)]);
  });

  it('claims nothing if the database can’t be reached', async () => {
    const doc = await createSubmission();
    vi.spyOn(Submission, 'findOneAndUpdate').mockImplementationOnce(() => ({
      lean: () => Promise.reject(new Error('database away')),
    }));
    const { processor, handler } = setup();
    await expect(processor.process(jobFor(doc))).rejects.toThrow('database away');
    expect(handler.calls).toEqual([]);
    expect(await stored(doc._id)).toMatchObject({ state: 'QUEUED', claims: 0 });
  });
});

describe('the lease while work runs', () => {
  it('is renewed, so a sweep leaves a long job alone', async () => {
    const doc = await createSubmission();
    let finish;
    const handler = scriptedHandler(() => new Promise((resolve) => (finish = resolve)));
    const { processor } = setup(handler, QUICK);
    const running = processor.process(jobFor(doc));
    await started(handler);
    const first = (await stored(doc._id)).lease.expiresAt;

    await sleep(1500); // well past the first expiry
    expect(await releaseExpiredLeases({ now: new Date() })).toEqual({ requeued: [], failed: [] });
    expect((await stored(doc._id)).lease.expiresAt.getTime()).toBeGreaterThan(first.getTime());
    expect(handler.calls[0].signal.aborted).toBe(false);

    finish();
    expect(await running).toBe('QUEUED');
    // No renewals afterwards.
    const after = await stored(doc._id);
    await sleep(300);
    expect(await stored(doc._id)).toEqual(after);
  });

  it('lost to another worker: the handler is aborted and the new holder untouched', async () => {
    const doc = await createSubmission();
    const handler = hangs(); // ignores the signal: the processor must not wait for it
    const { processor, lines } = setup(handler, QUICK);
    const running = processor.process(jobFor(doc));
    await started(handler);

    // The sweep decides it has expired, and another worker takes it.
    await releaseExpiredLeases({ now: new Date(Date.now() + 60_000) });
    const other = await claimSubmission(doc._id, { workerId: 'other', now: new Date() });
    const held = await stored(doc._id);

    expect(await running).toBe('settled');
    expect(handler.calls[0].signal.reason.message).toBe(STOP_REASONS.LEASE_LOST);
    expect(lines.join('')).toContain(STOP_REASONS.LEASE_LOST);
    expect(await stored(doc._id)).toEqual(held);
    // The old token is worth nothing now.
    const { token } = handler.calls[0];
    expect(await renewLease(doc._id, { token, now: new Date() })).toBe(false);
    expect(await releaseSubmission(doc._id, { token, now: new Date() })).toBeNull();
    expect(other.token).not.toBe(token);
  });

  it('can’t be renewed: the work is aborted once it has expired', async () => {
    const doc = await createSubmission();
    const handler = hangs();
    const { processor, lines } = setup(handler, QUICK);
    const real = Submission.updateOne.bind(Submission);
    let down = true;
    vi.spyOn(Submission, 'updateOne').mockImplementation((...args) =>
      down && args[1].$set?.['lease.expiresAt']
        ? Promise.reject(new Error('database away'))
        : real(...args),
    );
    const began = Date.now();
    const result = await processor.process(jobFor(doc));
    down = false;

    expect(Date.now() - began).toBeGreaterThanOrEqual(QUICK.leaseMs - 20);
    expect(handler.calls[0].signal.reason.message).toBe(STOP_REASONS.LEASE_LOST);
    expect(lines.join('')).toContain('Could not renew a lease');
    expect(result).toBe('QUEUED');
  });

  it('of a deleted account: the work is aborted and nothing comes back', async () => {
    const doc = await createSubmission();
    const handler = hangs();
    const { processor } = setup(handler, QUICK);
    const running = processor.process(jobFor(doc));
    await started(handler);

    await Submission.deleteMany({ studentId: doc.studentId });

    expect(await running).toBe('settled');
    expect(handler.calls[0].signal.reason.message).toBe(STOP_REASONS.LEASE_LOST);
    expect(await Submission.countDocuments()).toBe(0);
  });
});

describe('shutting down', () => {
  it('aborts running work and releases it, with the claim counted', async () => {
    const doc = await createSubmission();
    const handler = hangs();
    const { processor } = setup(handler);
    const running = processor.process(jobFor(doc));
    await started(handler);

    processor.stop();

    expect(await running).toBe('QUEUED');
    expect(handler.calls[0].signal.reason.message).toBe(STOP_REASONS.SHUTDOWN);
    expect(await stored(doc._id)).toMatchObject({
      state: 'QUEUED',
      claims: 1,
      lease: null,
      verdict: null,
    });
  });

  it('arriving while claiming: releases without starting the handler', async () => {
    const doc = await createSubmission();
    const { processor, handler } = setup();
    const running = processor.process(jobFor(doc));
    processor.stop();
    expect(await running).toBe('QUEUED');
    expect(handler.calls).toEqual([]);
    expect((await stored(doc._id)).lease).toBeNull();
  });

  it('takes no new work afterwards', async () => {
    const doc = await createSubmission();
    const { processor, handler } = setup();
    processor.stop();
    expect(await processor.process(jobFor(doc))).toBe('ignored');
    expect(handler.calls).toEqual([]);
    expect((await stored(doc._id)).claims).toBe(0);
  });
});
