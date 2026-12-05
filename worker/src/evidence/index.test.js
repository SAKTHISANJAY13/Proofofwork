import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EvidenceRebuild, EvidenceState } from '@proofwork/shared/models';
import { recalculateEvidence } from '@proofwork/shared/evidence';
import { connectTestDb, createTestClock, disconnectTestDb, recordingLogger } from '../test/db.js';
import { createEvidenceSweep, createEvidenceUpdates } from './index.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(() => EvidenceState.collection.deleteMany({}));

const clock = createTestClock();

const dueStates = (count) =>
  EvidenceState.create(
    Array.from({ length: count }, (_, i) => ({
      studentId: new EvidenceState()._id,
      rulesVersion: 'v1',
      revision: 1,
      dueAt: new Date(clock.now().getTime() - (count - i) * 1000),
    })),
  );

const pending = () => EvidenceState.countDocuments({ dueAt: { $ne: null } });

describe('the evidence sweep', () => {
  it('works through every due student, batch after batch', async () => {
    await dueStates(5);
    const { logger } = recordingLogger();
    const sweep = createEvidenceSweep({ clock, logger, batch: 2 });
    expect(await sweep()).toBe(5);
    expect(await pending()).toBe(0);
    expect(await sweep()).toBe(0);
  });

  it('records one failure and carries on with the others, logging no message', async () => {
    const [bad] = await dueStates(3);
    const { logger, lines } = recordingLogger();
    const recalculate = vi.fn((id, options) =>
      String(id) === String(bad._id)
        ? Promise.reject(new TypeError('SECRET_DETAIL'))
        : recalculateEvidence(id, options),
    );
    expect(await createEvidenceSweep({ clock, logger, recalculate })()).toBe(2);

    const failed = await EvidenceState.findById(bad._id).lean();
    expect(failed).toMatchObject({ failures: 1, lastError: { name: 'TypeError' } });
    expect(failed.dueAt.getTime()).toBeGreaterThan(clock.now().getTime());
    expect(lines.join('')).toContain('Could not recalculate evidence');
    expect(lines.join('') + JSON.stringify(failed)).not.toContain('SECRET_DETAIL');
  });

  it('stops between students when the worker is stopping', async () => {
    await dueStates(3);
    const { logger } = recordingLogger();
    let seen = 0;
    const sweep = createEvidenceSweep({
      clock,
      logger,
      stopping: () => seen > 0,
      recalculate: async () => {
        seen += 1;
        return true;
      },
    });
    expect(await sweep()).toBe(1);
    expect(seen).toBe(1);
  });
});

describe('the evidence loop', () => {
  it('still recalculates when the rebuild step fails, and reports the failure', async () => {
    await dueStates(2);
    const spy = vi.spyOn(EvidenceRebuild, 'findOne').mockImplementation(() => {
      throw new TypeError('SECRET_DETAIL');
    });
    const { logger, lines } = recordingLogger();
    const onSuccess = vi.fn();
    const updates = createEvidenceUpdates({
      env: { EVIDENCE_INTERVAL_MS: 600_000 },
      logger,
      clock,
      onSuccess,
    });
    updates.start();
    try {
      await vi.waitFor(async () => expect(await pending()).toBe(0), { timeout: 10_000 });
    } finally {
      await updates.stop();
      spy.mockRestore();
    }
    // The turn did its other work but is not reported as healthy.
    expect(onSuccess).not.toHaveBeenCalled();
    expect(lines.join('')).toContain('Evidence rebuild failed');
    expect(lines.join('')).toContain('TypeError');
    expect(lines.join('')).not.toContain('SECRET_DETAIL');
  });
});
