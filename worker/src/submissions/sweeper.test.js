import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Submission } from '@proofwork/shared/models';
import { claimSubmission, releaseSubmission } from '@proofwork/shared/submissions';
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
import { createSweeper } from './sweeper.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearSubmissions);

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** A sweeper over a queue that is just a list. */
function setup({ batch } = {}) {
  const clock = createTestClock(Date.parse('2026-05-01T10:00:00Z'));
  const delivered = [];
  const { logger, lines } = recordingLogger();
  const queue = {
    down: false,
    deliver: vi.fn(async (id) => {
      if (queue.down) throw new Error('queue down');
      delivered.push(id);
    }),
  };
  const sweeper = (options) =>
    createSweeper({ deliver: queue.deliver, clock, logger, batch, ...options });
  const add = (over) => createSubmission({ now: clock.now(), ...over });
  return { clock, delivered, queue, lines, sweeper, sweep: sweeper(), add };
}

const QUIET = { requeued: 0, failed: 0, delivered: 0, deliveryFailed: 0 };

describe('delivering waiting submissions', () => {
  it('delivers one the API never delivered, and not again until it is due', async () => {
    const { sweep, add, delivered, clock } = setup();
    const { _id } = await add();

    expect(await sweep()).toEqual({ ...QUIET, delivered: 1 });
    expect(await sweep()).toEqual(QUIET);
    clock.advance(MINUTE);
    expect(await sweep()).toEqual({ ...QUIET, delivered: 1 });

    expect(delivered).toEqual([String(_id), String(_id)]);
    expect(await stored(_id)).toMatchObject({
      state: 'QUEUED',
      claims: 0,
      dispatch: { deliveries: 2, lastDeliveredAt: clock.now() },
    });
  });

  it('works through more than one batch in a sweep', async () => {
    const { sweep, add, delivered } = setup({ batch: 3 });
    for (let i = 0; i < 10; i += 1) await add();
    expect(await sweep()).toEqual({ ...QUIET, delivered: 10 });
    expect(new Set(delivered).size).toBe(10);
  });

  it('delivers each once when several sweepers run together', async () => {
    const { sweeper, add, delivered } = setup({ batch: 50 });
    for (let i = 0; i < 25; i += 1) await add();
    const reports = await Promise.all([sweeper()(), sweeper()(), sweeper()(), sweeper()()]);
    expect(reports.reduce((sum, r) => sum + r.delivered, 0)).toBe(25);
    expect(delivered).toHaveLength(25);
    expect(new Set(delivered).size).toBe(25);
    expect(await Submission.countDocuments({ 'dispatch.deliveries': 1 })).toBe(25);
  });

  it('stops at the first failure and leaves everything due soon, claims unused', async () => {
    const { sweep, add, queue, clock, delivered } = setup();
    for (let i = 0; i < 5; i += 1) await add();
    queue.down = true;

    expect(await sweep()).toEqual({ ...QUIET, deliveryFailed: 1 });
    expect(queue.deliver).toHaveBeenCalledTimes(1);

    // However long the outage lasts, nothing is used up.
    for (let i = 0; i < 20; i += 1) {
      clock.advance(15 * SECOND);
      await sweep();
    }
    expect(await Submission.countDocuments({ state: 'QUEUED', claims: 0 })).toBe(5);

    queue.down = false;
    clock.advance(15 * SECOND);
    expect(await sweep()).toEqual({ ...QUIET, delivered: 5 });
    expect(new Set(delivered).size).toBe(5);
  });

  it('delivers a held submission if the sweeper that held it died', async () => {
    const { sweeper, add, clock, delivered } = setup();
    const { _id } = await add();
    const dies = sweeper({ deliver: () => new Promise(() => {}) });
    void dies();
    await vi.waitFor(async () =>
      expect((await stored(_id)).dispatch.nextAttemptAt).not.toEqual(clock.now()),
    );
    expect(await sweeper()()).toEqual(QUIET); // held
    clock.advance(MINUTE);
    expect(await sweeper()()).toEqual({ ...QUIET, delivered: 1 });
    expect(delivered).toEqual([String(_id)]);
  });

  it('ignores submissions that are held by a worker or have failed', async () => {
    const { sweep, add, clock } = setup();
    const held = await add();
    await claimSubmission(held._id, { workerId: 'w', now: clock.now() });
    const failed = await add();
    for (let i = 0; i < 3; i += 1) {
      const { token } = await claimSubmission(failed._id, { workerId: 'w', now: clock.now() });
      await releaseSubmission(failed._id, { token, now: clock.now(), fault: true });
    }
    clock.advance(MINUTE);
    expect(await sweep()).toEqual(QUIET);
  });

  it('survives a submission being deleted while it is delivered', async () => {
    const { sweeper, add } = setup();
    const { _id } = await add();
    const report = await sweeper({ deliver: () => Submission.deleteMany({}) })();
    expect(report.delivered).toBe(1);
    expect(await stored(_id)).toBeNull();
    expect(await Submission.countDocuments()).toBe(0);
  });
});

describe('recovering expired leases', () => {
  it('queues it again, and delivers it after the backoff', async () => {
    const { sweep, add, clock, delivered } = setup();
    const { _id } = await add();
    await claimSubmission(_id, { workerId: 'crashed', now: clock.now() });

    clock.advance(2 * MINUTE - 1);
    expect(await sweep()).toEqual(QUIET);
    clock.advance(1);
    expect(await sweep()).toEqual({ ...QUIET, requeued: 1 });
    expect(delivered).toEqual([]);
    clock.advance(15 * SECOND);
    expect(await sweep()).toEqual({ ...QUIET, delivered: 1 });
    expect(await stored(_id)).toMatchObject({ state: 'QUEUED', claims: 1, lease: null });
  });

  it('ends in INTERNAL_ERROR after the tenth lost claim and delivers no more', async () => {
    const { sweep, add, clock, delivered } = setup();
    const { _id } = await add();
    const reports = [];
    for (let i = 0; i < 10; i += 1) {
      await claimSubmission(_id, { workerId: 'crashed', now: clock.now() });
      clock.advance(2 * MINUTE);
      reports.push(await sweep());
      clock.advance(10 * MINUTE);
    }
    expect(reports.map((r) => [r.requeued, r.failed])).toEqual([...Array(9).fill([1, 0]), [0, 1]]);
    expect(await sweep()).toEqual(QUIET);
    expect(delivered).toEqual([]);
    expect(await stored(_id)).toMatchObject({
      state: 'INTERNAL_ERROR',
      claims: 10,
      faults: 0,
      verdict: null,
    });
  });

  it('logs ids and counts only', async () => {
    const { sweep, add, clock, queue, lines } = setup();
    const { _id } = await add();
    await claimSubmission(_id, { workerId: 'w', now: clock.now() });
    clock.advance(3 * MINUTE);
    await sweep();
    queue.down = true;
    clock.advance(MINUTE);
    await sweep();
    const logs = lines.join('');
    expect(logs).toContain(String(_id));
    expect(logs).not.toContain(SOURCE_MARKER);
    expect(logs).not.toMatch(/sourceCode|studentId/);
  });
});
