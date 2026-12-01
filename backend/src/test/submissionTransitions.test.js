import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Submission } from '@proofwork/shared/models';
import {
  claimSubmission,
  findDueSubmissions,
  holdForDelivery,
  recordDelivery,
  recordDeliveryFailure,
  releaseExpiredLeases,
  releaseSubmission,
  renewLease,
} from '@proofwork/shared/submissions';
import { clearDb, connectTestDb, createTestClock, disconnectTestDb } from './helpers.js';
import { createSubmission, stored } from './submissions.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const after = (clock, ms) => new Date(clock.now().getTime() + ms);

async function setup() {
  const clock = createTestClock(Date.parse('2026-05-01T10:00:00Z'));
  const { _id } = await createSubmission({ now: clock.now() });
  const claim = (workerId = 'worker-a') => claimSubmission(_id, { workerId, now: clock.now() });
  return { clock, _id, claim };
}

/** Everything that was sent; transitions must leave it alone. */
const PROCESSING_FIELDS = [
  'state',
  'claims',
  'faults',
  'lease',
  'dispatch',
  'failure',
  'stateChangedAt',
  'verdict',
  'evaluationId',
];
const sent = (doc) =>
  Object.fromEntries(Object.entries(doc).filter(([key]) => !PROCESSING_FIELDS.includes(key)));

describe('claiming', () => {
  it('takes a queued submission: one claim used, a lease with a fresh token', async () => {
    const { clock, _id, claim } = await setup();
    const taken = await claim();
    expect(taken.token).toEqual(expect.any(String));
    expect(taken.submission).toMatchObject({ state: 'PROCESSING', claims: 1 });
    expect(await stored(_id)).toMatchObject({
      state: 'PROCESSING',
      claims: 1,
      lease: { token: taken.token, workerId: 'worker-a', expiresAt: after(clock, 2 * MINUTE) },
    });
    expect(taken.submission.sourceCode).toBeUndefined();
  });

  it('is refused while someone holds it, even once the lease has run out', async () => {
    const { clock, claim } = await setup();
    await claim();
    expect(await claim('worker-b')).toBeNull();
    clock.advance(10 * MINUTE); // only releasing it makes it claimable again
    expect(await claim('worker-b')).toBeNull();
  });

  it('gives exactly one of many simultaneous claimers the submission', async () => {
    const { _id, claim } = await setup();
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => claim(`w${i}`)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await stored(_id)).toMatchObject({ claims: 1 });
  });

  it('finds nothing for a deleted submission and recreates nothing', async () => {
    const { clock, _id, claim } = await setup();
    const taken = await claim();
    await Submission.deleteMany({});
    const now = clock.now();
    expect(await claim()).toBeNull();
    expect(await renewLease(_id, { token: taken.token, now })).toBe(false);
    expect(await releaseSubmission(_id, { token: taken.token, now })).toBeNull();
    await recordDelivery({ _id, claims: 1, dispatch: { deliveries: 0 } }, { now });
    await recordDeliveryFailure({ _id, claims: 1 }, { now });
    expect(await holdForDelivery({ _id, claims: 1, dispatch: {} }, { now })).toBe(false);
    expect(await Submission.countDocuments()).toBe(0);
  });
});

describe('renewing', () => {
  it('extends the holder’s lease', async () => {
    const { clock, _id, claim } = await setup();
    const { token } = await claim();
    clock.advance(30 * SECOND);
    expect(await renewLease(_id, { token, now: clock.now() })).toBe(true);
    expect((await stored(_id)).lease.expiresAt).toEqual(after(clock, 2 * MINUTE));
  });

  it('is refused for another token', async () => {
    const { clock, _id, claim } = await setup();
    await claim();
    expect(await renewLease(_id, { token: 'guess', now: clock.now() })).toBe(false);
  });

  it('is refused once the lease has expired', async () => {
    const { clock, _id, claim } = await setup();
    const { token } = await claim();
    clock.advance(2 * MINUTE);
    expect(await renewLease(_id, { token, now: clock.now() })).toBe(false);
  });
});

describe('releasing', () => {
  it('returns it to the queue with a growing wait, keeping the claim count', async () => {
    const { clock, _id, claim } = await setup();
    for (const [claims, wait] of [
      [1, 15 * SECOND],
      [2, 30 * SECOND],
    ]) {
      const { token } = await claim();
      expect(await releaseSubmission(_id, { token, now: clock.now() })).toBe('QUEUED');
      expect(await stored(_id)).toMatchObject({
        state: 'QUEUED',
        claims,
        lease: null,
        failure: null,
        dispatch: { nextAttemptAt: after(clock, wait), deliveries: 0 },
      });
    }
  });

  it('doubles the wait with every claim, up to five minutes', async () => {
    const { clock, _id, claim } = await setup();
    const waits = [];
    for (let i = 0; i < 9; i += 1) {
      const { token } = await claim();
      await releaseSubmission(_id, { token, now: clock.now() });
      waits.push(((await stored(_id)).dispatch.nextAttemptAt - clock.now()) / SECOND);
    }
    expect(waits).toEqual([15, 30, 60, 120, 240, 300, 300, 300, 300]);
  });

  /** Release a fresh claim `count` times; the states that came of it. */
  async function releases({ clock, _id, claim }, count, options = {}) {
    const states = [];
    for (let i = 0; i < count; i += 1) {
      const { token } = await claim();
      states.push(await releaseSubmission(_id, { token, now: clock.now(), ...options }));
    }
    return states;
  }

  /** Nothing may ever touch it again. */
  async function expectGivenUp({ clock, claim }) {
    clock.advance(24 * 60 * MINUTE);
    expect(await claim()).toBeNull();
    expect(await findDueSubmissions({ now: clock.now() })).toEqual([]);
    expect(await releaseExpiredLeases({ now: clock.now() })).toEqual({ requeued: [], failed: [] });
  }

  it('gives up after the tenth claim: INTERNAL_ERROR, no verdict, never claimable again', async () => {
    const context = await setup();
    const { clock, _id } = context;
    const before = sent(await stored(_id));
    const states = await releases(context, 10);
    expect(states).toEqual([...Array(9).fill('QUEUED'), 'INTERNAL_ERROR']);
    const doc = await stored(_id);
    expect(doc).toMatchObject({
      state: 'INTERNAL_ERROR',
      claims: 10,
      faults: 0,
      lease: null,
      verdict: null,
      evaluationId: null,
      failure: { reason: 'CLAIMS_EXHAUSTED', at: clock.now() },
      dispatch: { nextAttemptAt: null },
    });
    expect(sent(doc)).toEqual(before);
    await expectGivenUp(context);
  });

  it('gives up after the third fault, long before the claims run out', async () => {
    const context = await setup();
    const states = await releases(context, 3, { fault: true });
    expect(states).toEqual(['QUEUED', 'QUEUED', 'INTERNAL_ERROR']);
    expect(await stored(context._id)).toMatchObject({
      claims: 3,
      faults: 3,
      verdict: null,
      failure: { reason: 'EVALUATION_FAULTS', at: context.clock.now() },
      dispatch: { nextAttemptAt: null },
    });
    await expectGivenUp(context);
  });

  it('counts faults across other releases, which add none', async () => {
    const context = await setup();
    await releases(context, 2, { fault: true });
    await releases(context, 4);
    expect(await stored(context._id)).toMatchObject({ state: 'QUEUED', claims: 6, faults: 2 });
    expect(await releases(context, 1, { fault: true })).toEqual(['INTERNAL_ERROR']);
    expect(await stored(context._id)).toMatchObject({ claims: 7, faults: 3 });
  });

  it('counts one fault when the same failed release is repeated', async () => {
    const { clock, _id, claim } = await setup();
    const { token } = await claim();
    await Promise.all(
      [0, 1, 2, 3].map(() => releaseSubmission(_id, { token, now: clock.now(), fault: true })),
    );
    expect(await stored(_id)).toMatchObject({ state: 'QUEUED', claims: 1, faults: 1 });
  });

  it('ignores a token that no longer holds it (late worker)', async () => {
    const { clock, _id, claim } = await setup();
    const first = await claim('worker-a');
    clock.advance(3 * MINUTE);
    await releaseExpiredLeases({ now: clock.now() });
    const second = await claim('worker-b');
    const held = await stored(_id);

    const now = clock.now();
    expect(await releaseSubmission(_id, { token: first.token, now })).toBeNull();
    expect(await renewLease(_id, { token: first.token, now })).toBe(false);
    expect(await stored(_id)).toEqual(held);
    expect(second.token).not.toBe(first.token);
  });

  it('doesn’t take the submission from a new holder who claimed it mid-release', async () => {
    const { clock, _id, claim } = await setup();
    const first = await claim('worker-a');
    const real = Submission.findOne.bind(Submission);
    let second;
    vi.spyOn(Submission, 'findOne').mockImplementationOnce((...args) => ({
      lean: async () => {
        const held = await real(...args).lean();
        // Between the late holder's read and its write: expiry, release, new claim.
        clock.advance(3 * MINUTE);
        await releaseExpiredLeases({ now: clock.now() });
        second = await claim('worker-b');
        return held;
      },
    }));

    expect(await releaseSubmission(_id, { token: first.token, now: clock.now() })).toBeNull();

    vi.restoreAllMocks();
    expect(await stored(_id)).toMatchObject({
      state: 'PROCESSING',
      claims: 2,
      lease: { token: second.token, workerId: 'worker-b' },
    });
  });

  it('happens once when the same release is repeated', async () => {
    const { clock, _id, claim } = await setup();
    const { token } = await claim();
    const results = await Promise.all(
      [0, 1, 2].map(() => releaseSubmission(_id, { token, now: clock.now() })),
    );
    expect(results.filter(Boolean)).toEqual(['QUEUED']);
  });
});

describe('expired leases', () => {
  it('are left alone until they expire', async () => {
    const { clock, claim } = await setup();
    await claim();
    clock.advance(2 * MINUTE - 1);
    expect(await releaseExpiredLeases({ now: clock.now() })).toEqual({ requeued: [], failed: [] });
  });

  it('are released as a used claim and no fault: the tenth ends in INTERNAL_ERROR', async () => {
    const { clock, _id, claim } = await setup();
    const outcomes = [];
    for (let i = 0; i < 10; i += 1) {
      await claim();
      clock.advance(2 * MINUTE);
      outcomes.push(await releaseExpiredLeases({ now: clock.now() }));
    }
    const id = String(_id);
    expect(outcomes).toEqual([
      ...Array(9).fill({ requeued: [id], failed: [] }),
      { requeued: [], failed: [id] },
    ]);
    expect(await stored(_id)).toMatchObject({
      state: 'INTERNAL_ERROR',
      claims: 10,
      faults: 0,
      verdict: null,
      failure: { reason: 'CLAIMS_EXHAUSTED' },
    });
  });

  it('are released once by concurrent sweeps', async () => {
    const { clock, _id, claim } = await setup();
    await claim();
    clock.advance(5 * MINUTE);
    const results = await Promise.all(
      [0, 1, 2, 3].map(() => releaseExpiredLeases({ now: clock.now() })),
    );
    expect(results.flatMap((r) => r.requeued)).toEqual([String(_id)]);
  });

  it('are not released if renewed between being found and being released', async () => {
    const { clock, _id, claim } = await setup();
    const { token } = await claim();
    clock.advance(2 * MINUTE);
    const real = Submission.updateOne.bind(Submission);
    vi.spyOn(Submission, 'updateOne').mockImplementationOnce((...args) => ({
      then: async (resolve, reject) => {
        // The holder's renewal lands first (it was sent just before expiry).
        await Submission.collection.updateOne(
          { _id },
          { $set: { 'lease.expiresAt': after(clock, MINUTE) } },
        );
        return real(...args).then(resolve, reject);
      },
    }));
    expect(await releaseExpiredLeases({ now: clock.now() })).toEqual({ requeued: [], failed: [] });
    vi.restoreAllMocks();
    expect(await stored(_id)).toMatchObject({ state: 'PROCESSING', lease: { token } });
  });
});

describe('delivery bookkeeping', () => {
  const dueIds = async (clock) =>
    (await findDueSubmissions({ now: clock.now() })).map((d) => String(d._id));

  it('lists queued submissions that are due, longest waiting first', async () => {
    const clock = createTestClock();
    const at = (ms) => createSubmission({ now: after(clock, ms) });
    const [newer, older] = [await at(-MINUTE), await at(-5 * MINUTE)];
    await at(MINUTE); // not due yet
    const taken = await at(-MINUTE);
    await claimSubmission(taken._id, { workerId: 'w', now: clock.now() });
    expect(await dueIds(clock)).toEqual([String(older._id), String(newer._id)]);
  });

  it('lets only one of several sweepers hold a due submission', async () => {
    const { clock, _id } = await setup();
    const [due] = await findDueSubmissions({ now: clock.now() });
    const held = await Promise.all([0, 1, 2].map(() => holdForDelivery(due, { now: clock.now() })));
    expect(held.filter(Boolean)).toHaveLength(1);
    expect((await stored(_id)).dispatch.nextAttemptAt).toEqual(after(clock, MINUTE));
    expect(await dueIds(clock)).toEqual([]);
    clock.advance(MINUTE); // the holder died: it becomes due again
    expect(await dueIds(clock)).toEqual([String(_id)]);
  });

  it('checks a delivered job less often each time, up to five minutes', async () => {
    const { clock, _id } = await setup();
    const waits = [];
    for (let i = 0; i < 5; i += 1) {
      const doc = await stored(_id);
      await recordDelivery(doc, { now: clock.now() });
      const { nextAttemptAt } = (await stored(_id)).dispatch;
      waits.push((nextAttemptAt - clock.now()) / MINUTE);
    }
    expect(waits).toEqual([1, 2, 4, 5, 5]);
    expect(await stored(_id)).toMatchObject({
      claims: 0,
      state: 'QUEUED',
      dispatch: { deliveries: 5, lastDeliveredAt: clock.now() },
    });
  });

  it('retries a failed delivery soon, without using a claim', async () => {
    const { clock, _id } = await setup();
    for (let i = 0; i < 10; i += 1) {
      await recordDeliveryFailure(await stored(_id), { now: clock.now() });
    }
    expect(await stored(_id)).toMatchObject({
      state: 'QUEUED',
      claims: 0,
      dispatch: { nextAttemptAt: after(clock, 15 * SECOND), deliveries: 0 },
    });
  });

  it('doesn’t overwrite the wait of a submission claimed since', async () => {
    const { clock, _id, claim } = await setup();
    const before = await stored(_id);
    const { token } = await claim();
    await releaseSubmission(_id, { token, now: clock.now() });
    const released = await stored(_id);
    await recordDelivery(before, { now: clock.now() });
    await recordDeliveryFailure(before, { now: clock.now() });
    expect(await holdForDelivery(before, { now: clock.now() })).toBe(false);
    expect(await stored(_id)).toEqual(released);
  });
});
