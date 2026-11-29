import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { Challenge, ChallengeVersion, Submission, User } from '@proofwork/shared/models';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  disconnectTestDb,
  seedUser,
  silentLogger,
} from '../../test/helpers.js';
import { editDraft, makeAdmin, newDraft, setupSkills } from '../../test/challenges.js';
import { UNBLOCKED, interleave, outcomeOf } from '../../test/interleave.js';
import { failSubmission, publishChallenge, stored, submitBody } from '../../test/submissions.js';
import { createChallengeLifecycle } from '../challenges/lifecycle.service.js';
import { createAccountDeletionService } from '../users/accountDeletion.service.js';
import { createSubmissionsService } from './submissions.service.js';

/**
 * Submitting and retrying against everything that can change under them, with the
 * dangerous order forced each time: one transaction is paused at a chosen step while
 * the other runs. Services are called directly, which stands for a request that
 * already passed authentication.
 */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

async function setup() {
  const ctx = buildTestApp();
  const { env, clock, submissionQueue } = ctx;
  const skills = await setupSkills();
  const admin = await makeAdmin(ctx);
  const challenge = await publishChallenge(admin, skills);
  const student = await seedUser(ctx, { email: 'racer@example.com', role: 'STUDENT' });
  const submissions = createSubmissionsService({
    env,
    clock,
    logger: silentLogger,
    submissionQueue,
  });
  const lifecycle = createChallengeLifecycle({ clock });
  const deletion = createAccountDeletionService({ clock });

  const body = submitBody();
  const submit =
    (input = body, who = student) =>
    () =>
      submissions.create(who.id, input);
  const retry = (id) => () => submissions.retry(student.id, id);
  const remove = () => deletion.deleteAccount(student.id, { password: STRONG_PASSWORD });

  /** Archive, or publish version 2, as the admin pages would. */
  const archive = () => lifecycle.archive(admin.id, challenge.id, { revision: challenge.revision });
  async function readyToRepublish() {
    const draft = await editDraft(admin, await newDraft(admin, challenge), {
      statement: 'Version two.',
    });
    return () => lifecycle.publish(admin.id, draft.id, { revision: draft.revision });
  }
  return {
    ctx,
    challenge,
    student,
    submissions,
    body,
    submit,
    retry,
    remove,
    archive,
    readyToRepublish,
  };
}

const status = async (challengeId) => (await Challenge.findById(challengeId).lean()).status;

/**
 * The approved archive behaviour (P7-7): whether a submission is accepted is decided by
 * its transaction's snapshot, taken at its first operation. An archive that overlaps it
 * doesn't invalidate it, even if the archive commits first, and nothing is written to
 * the challenge to force the two into order.
 *
 * Nothing here depends on timing: the archive is run to completion at an exact step of
 * the open transaction, and the order of the commits is read from the replica set's log.
 */
describe('an archive overlapping a submission (P7-7)', () => {
  const oplog = () => mongoose.connection.getClient().db('local').collection('oplog.rs');
  const logPosition = async () => (await oplog().find().sort({ $natural: -1 }).limit(1).next()).ts;

  /** The one transaction committed since `position` that wrote to `collection`. */
  async function commitThatWrote(collection, position) {
    const namespace = `${mongoose.connection.name}.${collection}`;
    const entries = await oplog()
      .find({ ts: { $gt: position }, 'o.applyOps.ns': namespace })
      .toArray();
    expect(entries, `commits writing ${collection}`).toHaveLength(1);
    const [{ ts, o }] = entries;
    return { at: ts, wrote: [...new Set(o.applyOps.map((op) => op.ns.split('.')[1]))].sort() };
  }

  /** Run `meanwhile` completely, once, just before or after a step of the transaction. */
  function atStep(Model, method, when, meanwhile) {
    const real = Model[method].bind(Model);
    return vi.spyOn(Model, method).mockImplementationOnce(async (...args) => {
      if (when === 'before') await meanwhile();
      const result = await real(...args);
      if (when === 'after') await meanwhile();
      return result;
    });
  }

  it('committed before the transaction’s first operation: refused', async () => {
    const { submit, archive } = await setup();
    atStep(User, 'updateOne', 'before', archive);
    await expect(submit()()).rejects.toMatchObject({ code: 'GONE', status: 410 });
    expect(await Submission.countDocuments()).toBe(0);
  });

  it.each([
    // The account guard is the first operation: the snapshot exists, the challenge unread.
    ['after the snapshot is taken, before the challenge is read', User, 'updateOne', 'after'],
    [
      'after the challenge is read, before the submission is written',
      Submission,
      'create',
      'before',
    ],
  ])(
    'committing %s: accepted, pinned, and committed after the archive',
    async (_when, Model, method, when) => {
      const { challenge, student, submit, archive, submissions } = await setup();
      const published = await ChallengeVersion.findOne({
        challengeId: challenge.id,
        number: 1,
      }).lean();
      const position = await logPosition();
      let whilePaused;
      const step = atStep(Model, method, when, async () => {
        await archive();
        // Seen from outside the transaction: the archive is in, the submission isn't.
        whilePaused = {
          challenge: await status(challenge.id),
          submissions: await Submission.countDocuments(),
        };
      });

      const result = await submit()();

      expect(whilePaused).toEqual({ challenge: 'ARCHIVED', submissions: 0 });
      expect(step).toHaveBeenCalledTimes(1); // accepted first time, not after a retry
      expect(result).toMatchObject({
        state: 'QUEUED',
        version: 1,
        challenge: { status: 'ARCHIVED' },
      });

      const archived = await commitThatWrote('challenges', position);
      const accepted = await commitThatWrote('submissions', position);
      expect(accepted.at.greaterThan(archived.at), 'archive committed first').toBe(true);
      // No guard on the challenge: submitting writes the account and the submission.
      expect(accepted.wrote).toEqual(['submissions', 'users']);

      const doc = await stored(result.id);
      expect(doc.challengeSnapshot).toMatchObject({
        challengeVersionId: published._id,
        versionNumber: 1,
      });
      expect(await submissions.challengeVersion(student.id, result.id)).toMatchObject({
        version: 1,
        status: 'ARCHIVED',
        isCurrent: false,
        statement: published.statement,
      });
    },
  );
});

describe('submitting against an archive or a new version (P7-7)', () => {
  it('a new version commits before the submission reads: refused as updated', async () => {
    const { submit, readyToRepublish } = await setup();
    const publish = await readyToRepublish();
    const run = await interleave(User, 'updateOne', outcomeOf(submit()), publish, UNBLOCKED);
    expect(run.finishedWhileOpen).toBe(true);
    expect(run.first.error).toMatchObject({
      code: 'CHALLENGE_UPDATED',
      details: { currentVersion: 2 },
    });
    expect(await Submission.countDocuments()).toBe(0);
  });

  it('a new version commits after the submission read: it stays pinned to the old', async () => {
    const { submit, readyToRepublish } = await setup();
    const publish = await readyToRepublish();
    const run = await interleave(Submission, 'create', submit(), publish, UNBLOCKED);
    expect(run.finishedWhileOpen).toBe(true);
    expect(run.first.version).toBe(1);
    const doc = await stored(run.first.id);
    const pinned = await ChallengeVersion.findById(doc.challengeSnapshot.challengeVersionId).lean();
    expect(pinned).toMatchObject({ number: 1, state: 'PUBLISHED' });
    expect(pinned.statement).not.toBe('Version two.');
  });

  it('a retried transaction reads the challenge again and sees the archive', async () => {
    const { submit, archive } = await setup();
    vi.spyOn(Submission, 'create').mockImplementationOnce(async () => {
      await archive();
      // What the driver receives on a write conflict: it reruns the whole callback.
      throw new mongoose.mongo.MongoServerError({
        message: 'forced conflict',
        errorLabels: ['TransientTransactionError'],
      });
    });
    await expect(submit()()).rejects.toMatchObject({ code: 'GONE' });
    expect(await Submission.countDocuments()).toBe(0);
  });

  it('a retried transaction stores exactly one submission', async () => {
    const { ctx, submit } = await setup();
    vi.spyOn(Submission, 'create').mockImplementationOnce(async () => {
      throw new mongoose.mongo.MongoServerError({
        message: 'forced conflict',
        errorLabels: ['TransientTransactionError'],
      });
    });
    const result = await submit()();
    expect(await Submission.countDocuments()).toBe(1);
    expect(ctx.submissionQueue.delivered).toEqual([result.id]);
  });

  it('students submitting to the same challenge don’t wait for each other', async () => {
    const { ctx, submit } = await setup();
    const other = await seedUser(ctx, { email: 'second@example.com', role: 'STUDENT' });
    const run = await interleave(
      Submission,
      'create',
      submit(),
      outcomeOf(submit(submitBody(), other)),
      UNBLOCKED,
    );
    expect(run.finishedWhileOpen).toBe(true);
    expect(run.second.error).toBeUndefined();
    expect(await Submission.countDocuments()).toBe(2);
  });
});

describe('the same request twice', () => {
  it('the second waits for the first and gets the same submission', async () => {
    const { ctx, submit } = await setup();
    const run = await interleave(Submission, 'create', submit(), outcomeOf(submit()));
    expect(run.finishedWhileOpen).toBe(false);
    expect(run.second.value.id).toBe(run.first.id);
    expect(await Submission.countDocuments()).toBe(1);
    expect(ctx.submissionQueue.delivered).toEqual([run.first.id]);
  });
});

describe('retrying', () => {
  async function failedSubmission() {
    const context = await setup();
    const { id } = await context.submit()();
    await failSubmission(id);
    return { ...context, id };
  }

  it('twice at once: the second waits and gets the same new submission', async () => {
    const { retry, id } = await failedSubmission();
    const run = await interleave(Submission, 'create', retry(id), outcomeOf(retry(id)));
    expect(run.finishedWhileOpen).toBe(false);
    expect(run.second.value.id).toBe(run.first.id);
    expect(await Submission.countDocuments()).toBe(2);
  });

  it('against an archive: both succeed', async () => {
    const { retry, archive, id } = await failedSubmission();
    const run = await interleave(Submission, 'create', retry(id), archive, UNBLOCKED);
    expect(run.first).toMatchObject({ attempt: 2, version: 1 });
    expect(await Submission.countDocuments()).toBe(2);
  });
});

describe.each([
  ['submitting', async (context) => context.submit()],
  [
    'retrying',
    async (context) => {
      const { id } = await context.submit()();
      await failSubmission(id);
      return context.retry(id);
    },
  ],
])('%s against account deletion', (_name, prepare) => {
  const nothingLeft = async (student) => {
    expect(await User.countDocuments({ _id: student.id })).toBe(0);
    expect(await Submission.countDocuments()).toBe(0);
  };

  it('deletion commits first: refused, nothing is recreated', async () => {
    const context = await setup();
    const action = await prepare(context);
    const run = await interleave(User, 'updateOne', outcomeOf(action), context.remove, UNBLOCKED);
    expect(run.finishedWhileOpen).toBe(true);
    expect(run.first.error?.code).toBe('UNAUTHENTICATED');
    await nothingLeft(context.student);
  });

  it('deletion starts while it is open: it waits, then removes the new record too', async () => {
    const context = await setup();
    const action = await prepare(context);
    const run = await interleave(Submission, 'create', action, outcomeOf(context.remove));
    expect(run.finishedWhileOpen).toBe(false);
    expect(run.second.error).toBeUndefined();
    await nothingLeft(context.student);
  });

  it('it commits while the deletion is open: the deletion reruns and removes it', async () => {
    const context = await setup();
    const action = await prepare(context);
    const run = await interleave(Submission, 'deleteMany', context.remove, outcomeOf(action), {
      after: true,
      ...UNBLOCKED,
    });
    expect(run.finishedWhileOpen).toBe(true);
    await nothingLeft(context.student);
  });
});
