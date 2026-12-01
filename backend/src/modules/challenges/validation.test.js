/**
 * Checking published versions (P8-6): the administrator's request, what the pages
 * show of a result, and what recording one changes. The check itself runs in the
 * worker (worker/src/validation).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { AuditLog, ChallengeValidation, ChallengeVersion } from '@proofwork/shared/models';
import { claimSubmission } from '@proofwork/shared/submissions';
import { recordValidation } from '@proofwork/shared/validation';
import { buildTestApp, clearDb, connectTestDb, disconnectTestDb } from '../../test/helpers.js';
import {
  expectData,
  get,
  makeAdmin,
  newDraft,
  publish,
  publishableDraft,
  setupSkills,
  url,
} from '../../test/challenges.js';
import { createSubmission, stored } from '../../test/submissions.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

async function setup() {
  const ctx = buildTestApp();
  const skills = await setupSkills();
  const admin = await makeAdmin(ctx);
  const challenge = await publish(admin, await publishableDraft(admin, skills));
  const version = await ChallengeVersion.findOne({ number: 1 }).lean();
  const ask = (number = 1, body = {}, id = challenge.id) =>
    admin.client.post(`/api/admin/challenges/${id}/versions/${number}/validate`, body);
  return { ctx, skills, admin, challenge, version, ask };
}

const result = (version, over = {}) => ({
  challengeId: version.challengeId,
  challengeVersionId: version._id,
  versionNumber: version.number,
  status: 'PASSED',
  tests: [
    { visibility: 'PUBLIC', verdict: 'ACCEPTED', cpuTimeMs: 10, wallTimeMs: 11, memoryKb: 900 },
    { visibility: 'HIDDEN', verdict: 'ACCEPTED', cpuTimeMs: 620, wallTimeMs: 640, memoryKb: 950 },
  ],
  maxCpuTimeMs: 620,
  maxMemoryKb: 950,
  slow: true,
  imageId: 'sha256:test',
  runtime: 'runsc',
  compiler: 'g++ (test)',
  ...over,
});

describe('POST /api/admin/challenges/:id/versions/:number/validate', () => {
  it('asks the worker for a check, and records that it was asked', async () => {
    const { ctx, challenge, version, ask } = await setup();
    const before = await ChallengeVersion.findById(version._id).lean();

    const res = await ask();

    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ requested: true });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(ctx.validationQueue.requested).toEqual([String(version._id)]);
    expect(
      await AuditLog.findOne({ action: 'CHALLENGE_VALIDATION_REQUESTED' }).lean(),
    ).toMatchObject({
      details: { version: 1 },
      targetId: new mongoose.Types.ObjectId(challenge.id),
    });
    // Asking changes nothing: no check has run.
    expect(await ChallengeVersion.findById(version._id).lean()).toEqual(before);
    expect(await ChallengeValidation.countDocuments()).toBe(0);
  });

  it('works for an archived challenge: its submissions may still need grading', async () => {
    const { admin, challenge, ask } = await setup();
    await expectData(
      admin.client.post(url(challenge, '/archive'), { revision: challenge.revision }),
    );
    expect((await ask()).status).toBe(202);
  });

  it('refuses a draft, an unknown version or challenge, and a body', async () => {
    const { ctx, admin, challenge, ask } = await setup();
    await newDraft(admin, challenge);
    expect((await ask(2)).body.error.code).toBe('CONFLICT');
    expect((await ask(9)).status).toBe(404);
    expect((await ask(1, {}, '0123456789abcdef01234567')).status).toBe(404);
    expect((await ask(1, { force: true })).status).toBe(400);
    expect((await ask('one')).status).toBe(400);
    expect(ctx.validationQueue.requested).toEqual([]);
  });

  it('says so when it can’t be queued, and records nothing', async () => {
    const { ctx, ask } = await setup();
    ctx.validationQueue.fail = true;
    const res = await ask();
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(await AuditLog.countDocuments({ action: 'CHALLENGE_VALIDATION_REQUESTED' })).toBe(0);
  });
});

describe('what administrators see of a check', () => {
  const view = async (admin, challenge) => (await get(admin, challenge)).current.validation;

  it('is nothing before one has run', async () => {
    const { admin, challenge } = await setup();
    expect(await view(admin, challenge)).toBeNull();
  });

  it('is the newest result, with tests in order and nothing of the machine', async () => {
    const { admin, challenge, version } = await setup();
    await recordValidation(
      result(version, {
        status: 'FAILED',
        reason: 'COMPILATION_FAILED',
        compileOutput: 'main.cpp:1:1: error: nope',
        tests: [],
        maxCpuTimeMs: null,
        maxMemoryKb: null,
        slow: false,
      }),
      { now: new Date('2026-05-01T10:00:00Z') },
    );
    expect(await view(admin, challenge)).toMatchObject({
      status: 'FAILED',
      reason: 'COMPILATION_FAILED',
      compileOutput: 'main.cpp:1:1: error: nope',
    });

    await recordValidation(result(version), { now: new Date('2026-05-02T10:00:00Z') });
    const shown = await view(admin, challenge);
    expect(shown).toEqual({
      status: 'PASSED',
      reason: null,
      compileOutput: null,
      tests: [
        { number: 1, visibility: 'PUBLIC', verdict: 'ACCEPTED', cpuTimeMs: 10, memoryKb: 900 },
        { number: 2, visibility: 'HIDDEN', verdict: 'ACCEPTED', cpuTimeMs: 620, memoryKb: 950 },
      ],
      maxCpuTimeMs: 620,
      maxMemoryKb: 950,
      slow: true,
      compiler: 'g++ (test)',
      finishedAt: '2026-05-02T10:00:00.000Z',
    });
    const page = await expectData(admin.client.get(url(challenge, '/versions/1')));
    expect(page.validation).toEqual(shown);
    expect(page.validatedAt).toBe('2026-05-02T10:00:00.000Z');
  });
});

describe('recording a check', () => {
  const now = new Date('2026-05-01T10:00:00Z');
  const later = new Date('2026-05-03T10:00:00Z');

  /** A submission queued for a version, not due for a while. */
  async function waiting(version, over = {}) {
    const doc = await createSubmission({
      challengeId: version.challengeId,
      challengeSnapshot: {
        challengeVersionId: version._id,
        versionNumber: version.number,
        difficulty: 'EASY',
        skillIds: [],
        limits: { timeLimitMs: 1000, memoryLimitMb: 256 },
      },
      dispatch: { nextAttemptAt: later, deliveries: 4, lastDeliveredAt: null },
      ...over,
    });
    return doc._id;
  }

  const validatedAt = async (version) =>
    (await ChallengeVersion.findById(version._id).lean()).validatedAt;

  it('validates a version that passed, and makes its waiting submissions due', async () => {
    const { version } = await setup();
    const mine = await waiting(version);
    const other = await waiting({ ...version, _id: new mongoose.Types.ObjectId() });
    const held = await waiting(version);
    await claimSubmission(held, { workerId: 'w', now });
    const heldBefore = await stored(held);
    const untouched = await stored(other);
    const published = await ChallengeVersion.findById(version._id).lean();

    expect(await recordValidation(result(version), { now })).toEqual({ validated: true });

    expect(await ChallengeVersion.findById(version._id).lean()).toEqual({
      ...published,
      validatedAt: now,
    });
    expect((await stored(mine)).dispatch).toMatchObject({ nextAttemptAt: now, deliveries: 0 });
    expect(await stored(other)).toEqual(untouched);
    expect(await stored(held)).toEqual(heldBefore);
  });

  it('keeps the first validation, whatever later checks find', async () => {
    const { version } = await setup();
    await recordValidation(result(version), { now });
    expect(await recordValidation(result(version), { now: later })).toEqual({ validated: false });
    await recordValidation(result(version, { status: 'FAILED', reason: 'TESTS_FAILED' }), {
      now: later,
    });
    expect(await validatedAt(version)).toEqual(now);
    expect(await ChallengeValidation.countDocuments()).toBe(3);
  });

  it('leaves a version that failed unvalidated and its submissions waiting', async () => {
    const { version } = await setup();
    const mine = await waiting(version);
    const before = await stored(mine);
    await recordValidation(result(version, { status: 'FAILED', reason: 'TESTS_FAILED' }), { now });
    expect(await validatedAt(version)).toBeNull();
    expect(await stored(mine)).toEqual(before);
  });

  it('never validates a draft', async () => {
    const { admin, challenge } = await setup();
    await newDraft(admin, challenge);
    const draft = await ChallengeVersion.findOne({ number: 2 }).lean();
    expect(await recordValidation(result(draft), { now })).toEqual({ validated: false });
    expect(await validatedAt(draft)).toBeNull();
  });

  it('changes nothing if the result can’t be stored', async () => {
    const { version } = await setup();
    await expect(
      recordValidation(result(version, { reason: 'nonsense' }), { now }),
    ).rejects.toThrow(/reason/);
    expect(await validatedAt(version)).toBeNull();
    expect(await ChallengeValidation.countDocuments()).toBe(0);
  });

  it('validates once when two workers pass it together', async () => {
    const { version } = await setup();
    const outcomes = await Promise.all([
      recordValidation(result(version), { now }),
      recordValidation(result(version), { now: later }),
    ]);
    expect(outcomes.filter((o) => o.validated)).toHaveLength(1);
    expect(await ChallengeValidation.countDocuments()).toBe(2);
  });
});
