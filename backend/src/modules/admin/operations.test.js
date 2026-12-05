import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { EmailStat, EvidenceState, Submission } from '@proofwork/shared/models';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

async function operations(options) {
  const ctx = buildTestApp(options);
  const admin = await seedUser(ctx, { email: 'admin@proofwork.example', role: 'ADMIN' });
  const read = async () => {
    const res = await admin.client.get('/api/admin/operations');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    return res.body.data;
  };
  return { ctx, read };
}

const stored = (state, createdAt, extra = {}) =>
  Submission.collection.insertOne({
    studentId: new mongoose.Types.ObjectId(),
    requestId: String(new mongoose.Types.ObjectId()),
    state,
    createdAt,
    ...extra,
  });

describe('GET /api/admin/operations', () => {
  it('reports no worker as none, not as healthy', async () => {
    const { read } = await operations();
    expect(await read()).toMatchObject({
      api: { database: 'up', redis: 'up' },
      workers: [],
      queues: { evaluation: { waiting: 0, active: 0, delayed: 0 } },
      submissions: { queued: 0, oldestQueuedAt: null, processing: 0, leaseExpired: 0 },
      evidence: { pending: 0, failing: 0, rebuild: null },
    });
  });

  it('counts the backlog, expired leases, internal errors and evidence waiting', async () => {
    const { ctx, read } = await operations();
    const now = ctx.clock.now();
    const earlier = new Date(now.getTime() - 60_000);
    await stored('QUEUED', now);
    await stored('QUEUED', earlier);
    await stored('PROCESSING', now, { lease: { expiresAt: earlier } });
    await stored('PROCESSING', now, { lease: { expiresAt: new Date(now.getTime() + 60_000) } });
    await stored('INTERNAL_ERROR', now);
    await EvidenceState.create({
      studentId: new mongoose.Types.ObjectId(),
      rulesVersion: 'v1',
      dueAt: now,
      failures: 2,
    });
    const data = await read();
    expect(data.submissions).toEqual({
      queued: 2,
      oldestQueuedAt: earlier.toISOString(),
      processing: 2,
      leaseExpired: 1,
      internalErrors: 1,
    });
    expect(data.evidence).toMatchObject({ pending: 1, failing: 1 });
    expect(JSON.stringify(data)).not.toContain('studentId');
  });

  it('adds up a week of email counts, and nothing about anyone', async () => {
    const { ctx, read } = await operations();
    const day = (ago) =>
      new Date(ctx.clock.now().getTime() - ago * 86_400_000).toISOString().slice(0, 10);
    await EmailStat.create([
      { day: day(0), template: 'VERIFY_EMAIL', accepted: 3, retried: 2 },
      { day: day(6), template: 'ORG_INVITE', accepted: 1, failed: 4, dropped: 1 },
      { day: day(7), template: 'ORG_INVITE', failed: 100 },
    ]);
    expect((await read()).emailDelivery).toEqual({
      days: 7,
      accepted: 4,
      retried: 2,
      failed: 4,
      dropped: 1,
    });
  });

  it('says unknown, never zero, when Redis can’t be read', async () => {
    const { ctx, read } = await operations({
      health: {
        getDbState: () => 'connected',
        pingDb: async () => true,
        getRedisState: () => 'end',
        pingRedis: async () => {
          throw new Error('redis://user:secret@host');
        },
      },
    });
    ctx.operations.fail = true;
    const data = await read();
    expect(data.api.redis).toBe('down');
    expect(data.workers).toBeNull();
    expect(data.queues).toBeNull();
    expect(data.submissions.queued).toBe(0);
    expect(JSON.stringify(data)).not.toContain('secret');
  });
});
