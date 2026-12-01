import { describe, it, expect } from 'vitest';
import {
  EVALUATION_JOB_OPTIONS,
  QUEUES,
  createRecoveringQueue,
  emailJobSchema,
  ensureValidationJob,
  evaluationJobId,
  evaluationJobSchema,
  validationJobId,
  validationJobSchema,
} from './index.js';

const userId = '0123456789abcdef01234567';

describe('emailJobSchema', () => {
  it('requires sealedToken for token emails', () => {
    expect(emailJobSchema.safeParse({ template: 'VERIFY_EMAIL', userId }).success).toBe(false);
    expect(
      emailJobSchema.safeParse({ template: 'VERIFY_EMAIL', userId, sealedToken: 'x' }).success,
    ).toBe(true);
  });

  it('forbids sealedToken for notice emails', () => {
    expect(emailJobSchema.safeParse({ template: 'PASSWORD_CHANGED', userId }).success).toBe(true);
    expect(
      emailJobSchema.safeParse({ template: 'PASSWORD_CHANGED', userId, sealedToken: 'x' }).success,
    ).toBe(false);
  });

  it('rejects unknown fields such as a plaintext email or token', () => {
    expect(
      emailJobSchema.safeParse({ template: 'PASSWORD_CHANGED', userId, email: 'a@b.c' }).success,
    ).toBe(false);
  });

  it('organization notices need exactly a recipient and an organization', () => {
    const orgId = 'abcdefabcdefabcdefabcdef';
    for (const template of ['ORG_APPROVED', 'ORG_REJECTED']) {
      expect(emailJobSchema.safeParse({ template, userId, orgId }).success).toBe(true);
      expect(emailJobSchema.safeParse({ template, userId }).success).toBe(false);
      expect(emailJobSchema.safeParse({ template, userId, orgId, sealedToken: 'x' }).success).toBe(
        false,
      );
      expect(emailJobSchema.safeParse({ template, userId, orgId, name: 'Acme' }).success).toBe(
        false,
      );
    }
    // Account emails can't carry an organization.
    expect(emailJobSchema.safeParse({ template: 'PASSWORD_CHANGED', userId, orgId }).success).toBe(
      false,
    );
  });

  it('an invitation names the invitation and a sealed token, never an address', () => {
    const job = { template: 'ORG_INVITE', inviteId: userId, sealedToken: 'x' };
    expect(emailJobSchema.safeParse(job).success).toBe(true);
    for (const bad of [
      { ...job, sealedToken: undefined },
      { ...job, inviteId: undefined },
      { ...job, userId },
      { ...job, email: 'a@b.c' },
      { ...job, token: 'plain' },
    ]) {
      expect(emailJobSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('rejects unknown templates', () => {
    expect(emailJobSchema.safeParse({ template: 'NOPE', userId }).success).toBe(false);
  });
});

describe('evaluation job contract', () => {
  const submissionId = userId;

  it('carries a submission id and nothing else', () => {
    expect(evaluationJobSchema.parse({ submissionId })).toEqual({ submissionId });
    for (const extra of [
      { sourceCode: 'int main(){}' },
      { studentId: userId },
      { language: 'cpp17' },
      { tests: [] },
      { attempt: 1 },
    ]) {
      expect(evaluationJobSchema.safeParse({ submissionId, ...extra }).success).toBe(false);
    }
    expect(evaluationJobSchema.safeParse({}).success).toBe(false);
    expect(evaluationJobSchema.safeParse({ submissionId: 'nope' }).success).toBe(false);
  });

  it('has one safe id per submission, with no ":" (BullMQ rejects it)', () => {
    expect(evaluationJobId(submissionId)).toBe(`submission-${submissionId}`);
    expect(evaluationJobId(submissionId)).not.toContain(':');
  });

  it('leaves retries to MongoDB and keeps no finished job', () => {
    expect(EVALUATION_JOB_OPTIONS).toEqual({
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: true,
    });
    expect(QUEUES.EVALUATION).toBe('evaluation');
  });
});

describe('validation job contract', () => {
  const challengeVersionId = userId;

  it('carries a version id and nothing else', () => {
    expect(validationJobSchema.parse({ challengeVersionId })).toEqual({ challengeVersionId });
    for (const extra of [
      { referenceSolution: 'int main(){}' },
      { tests: [] },
      { requestedBy: userId },
    ]) {
      expect(validationJobSchema.safeParse({ challengeVersionId, ...extra }).success).toBe(false);
    }
    expect(validationJobSchema.safeParse({}).success).toBe(false);
    expect(validationJobSchema.safeParse({ challengeVersionId: 'nope' }).success).toBe(false);
  });

  it('keeps one waiting job per version, replacing one that will never run', async () => {
    expect(QUEUES.VALIDATION).toBe('validation');
    expect(validationJobId(challengeVersionId)).not.toContain(':');
    const added = [];
    let existing = null;
    const queue = {
      getJob: async () => existing,
      add: async (...args) => added.push(args),
    };
    expect(await ensureValidationJob(queue, challengeVersionId)).toBe('added');
    expect(added).toEqual([
      [
        'validate',
        { challengeVersionId },
        { ...EVALUATION_JOB_OPTIONS, jobId: `version-${challengeVersionId}` },
      ],
    ]);
    existing = { getState: async () => 'waiting' };
    expect(await ensureValidationJob(queue, challengeVersionId)).toBe('present');
    let removed = 0;
    existing = { getState: async () => 'failed', remove: async () => (removed += 1) };
    expect(await ensureValidationJob(queue, challengeVersionId)).toBe('added');
    expect([removed, added.length]).toEqual([1, 2]);
  });

  it('refuses a bad id before touching the queue', async () => {
    await expect(ensureValidationJob({}, 'nope')).rejects.toThrow();
  });
});

describe('createRecoveringQueue', () => {
  /** Queues whose set-up the test settles by hand. */
  function factory() {
    const made = [];
    const create = () => {
      const queue = { closed: 0 };
      const setUp = new Promise((resolve, reject) => Object.assign(queue, { resolve, reject }));
      queue.waitUntilReady = () => setUp;
      queue.close = async () => {
        queue.closed += 1;
      };
      made.push(queue);
      return queue;
    };
    return { made, create };
  }
  const settled = () => new Promise((resolve) => setImmediate(resolve));

  it('makes one queue on first use and keeps it while pending and once ready', async () => {
    const { made, create } = factory();
    const producer = createRecoveringQueue(create);
    expect(made).toHaveLength(0);
    const first = producer.get();
    expect(producer.get()).toBe(first); // still waiting for Redis
    first.resolve();
    await settled();
    expect(producer.get()).toBe(first);
    expect([made.length, first.closed]).toEqual([1, 0]);
  });

  it('closes a queue whose set-up failed and makes a new one, as often as needed', async () => {
    const { made, create } = factory();
    const producer = createRecoveringQueue(create);
    for (let i = 0; i < 3; i += 1) {
      producer.get().reject(new Error('connection lost'));
      await settled();
    }
    const working = producer.get();
    working.resolve();
    await settled();
    expect(producer.get()).toBe(working);
    expect(made.map((q) => q.closed)).toEqual([1, 1, 1, 0]);
  });

  it('closes the current queue, and only that one', async () => {
    const { made, create } = factory();
    const producer = createRecoveringQueue(create);
    await producer.close(); // never used
    const queue = producer.get();
    await producer.close();
    expect(queue.closed).toBe(1);
    // A late failure of the closed one doesn't drop its successor.
    const next = producer.get();
    queue.reject(new Error('closed while setting up'));
    await settled();
    expect(producer.get()).toBe(next);
    expect(made).toHaveLength(2);
  });
});
