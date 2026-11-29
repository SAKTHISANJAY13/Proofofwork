import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Submission, User } from '@proofwork/shared/models';
import { claimSubmission, releaseSubmission } from '@proofwork/shared/submissions';
import { withTransaction } from '../../lib/transaction.js';
import { guardActiveUser } from '../../lib/userGuard.js';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';
import { UNBLOCKED, interleave, outcomeOf } from '../../test/interleave.js';
import { createSubmission, submissionData } from '../../test/submissions.js';
import { createAccountDeletionService } from './accountDeletion.service.js';

/**
 * Account deletion against a transaction that creates a submission the way every such
 * transaction must (account guard first), with the dangerous order forced each time.
 * The submit and retry services are raced the same way in modules/submissions.
 */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

async function setup() {
  const ctx = buildTestApp();
  const person = await seedUser(ctx, { email: 'race@example.com', role: 'STUDENT' });
  const deletion = createAccountDeletionService({ clock: ctx.clock });
  const submit = () =>
    withTransaction(async (session) => {
      await guardActiveUser(person.id, session);
      await Submission.create([submissionData({ studentId: person.user._id })], { session });
    });
  const remove = () => deletion.deleteAccount(person.id, { password: STRONG_PASSWORD });
  return { person, submit, remove };
}

const nothingLeft = async () => {
  expect(await User.countDocuments()).toBe(0);
  expect(await Submission.countDocuments()).toBe(0);
};

describe('deletion against creating a submission', () => {
  it('deletion commits while the submission is about to start: it is refused', async () => {
    const { submit, remove } = await setup();
    const run = await interleave(User, 'updateOne', outcomeOf(submit), remove, UNBLOCKED);
    expect(run.finishedWhileOpen).toBe(true);
    expect(run.first.error?.code).toBe('UNAUTHENTICATED');
    await nothingLeft();
  });

  it('deletion runs while the submission holds the account: it waits, then removes it', async () => {
    const { submit, remove } = await setup();
    const run = await interleave(Submission, 'create', submit, outcomeOf(remove));
    expect(run.finishedWhileOpen).toBe(false);
    expect(run.second.error).toBeUndefined();
    await nothingLeft();
  });

  it('the submission is written while the deletion is open: nothing is left over', async () => {
    const { submit, remove } = await setup();
    // Paused after the deletion removed the old submissions, before it commits.
    const run = await interleave(Submission, 'deleteMany', remove, outcomeOf(submit), {
      after: true,
      ...UNBLOCKED,
    });
    // It commits inside the deletion's window; the deletion then conflicts and reruns.
    expect(run.finishedWhileOpen).toBe(true);
    expect(run.second.error).toBeUndefined();
    await nothingLeft();
  });
});

describe('deletion against a worker', () => {
  it('claiming while the deletion is open: the claim ends up with nothing', async () => {
    const { person, remove } = await setup();
    const { _id } = await createSubmission({ studentId: person.user._id });
    const claim = outcomeOf(() => claimSubmission(_id, { workerId: 'w', now: new Date() }));

    const run = await interleave(Submission, 'deleteMany', remove, claim, { after: true });

    // The worker's write waits for the deletion to commit, then matches nothing.
    expect(run.finishedWhileOpen).toBe(false);
    expect(run.second).toEqual({ value: null });
    await nothingLeft();
  });

  it('holding a claim while the account goes: its release recreates nothing', async () => {
    const { person, remove } = await setup();
    const { _id } = await createSubmission({ studentId: person.user._id });
    const { token } = await claimSubmission(_id, { workerId: 'w', now: new Date() });
    await remove();
    expect(await releaseSubmission(_id, { token, now: new Date() })).toBeNull();
    await nothingLeft();
  });
});
