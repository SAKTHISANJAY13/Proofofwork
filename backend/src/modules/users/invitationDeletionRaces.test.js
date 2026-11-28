import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, OrganizationInvite, OrganizationMember, User } from '@proofwork/shared/models';
import { sha256 } from '@proofwork/shared/crypto';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  disconnectTestDb,
  silentLogger,
} from '../../test/helpers.js';
import {
  addMember,
  employer,
  expectConsistentOrganizations,
  interleave,
  invite,
  makeOrg,
} from '../../test/organizations.js';
import { createInvitesService } from '../organizations/invites.service.js';
import { createAccountDeletionService } from './accountDeletion.service.js';

/**
 * Account deletion against invitation creation and acceptance, with the dangerous
 * order forced each time: one transaction is paused at a chosen step while the other
 * runs. The services are called directly, which stands for a request that passed
 * authentication just before the deletion signed the account out.
 */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

let ctx;
let invites;
let deletion;
beforeEach(() => {
  ctx = buildTestApp();
  const { env, clock, emailQueue } = ctx;
  invites = createInvitesService({ env, clock, emailQueue, logger: silentLogger });
  deletion = createAccountDeletionService({ clock });
});

/** For orderings where the second operation should get through while the first waits. */
const UNBLOCKED = { wait: 10_000 };
const remove = (person) => () => deletion.deleteAccount(person.id, { password: STRONG_PASSWORD });
/** Run a call and report how it ended, instead of throwing. */
const outcomeOf = (call) => () =>
  call().then(
    (value) => ({ value }),
    (error) => ({ error }),
  );

/** Nothing left that belongs to, or points at, the deleted account. */
async function expectAccountGone(person) {
  expect(await User.countDocuments({ _id: person.id })).toBe(0);
  expect(await OrganizationMember.countDocuments({ userId: person.id })).toBe(0);
  expect(
    await OrganizationInvite.countDocuments({
      $or: [{ email: person.user.email }, { invitedBy: person.id }, { acceptedBy: person.id }],
    }),
  ).toBe(0);
  expect(
    await AuditLog.countDocuments({ $or: [{ actorId: person.id }, { subjectId: person.id }] }),
  ).toBe(0);
  await expectConsistentOrganizations();
}

// ---------------------------------------------------------------------------
// Acceptance: the invitee deletes their account while accepting
// ---------------------------------------------------------------------------

describe('deletion against accepting an invitation', () => {
  async function invited() {
    const { orgId, owner } = await makeOrg(ctx);
    const person = await employer(ctx);
    const { token } = await invite(ctx, owner, person.user.email);
    return { orgId, owner, person, accept: () => invites.accept(person.id, token) };
  }

  it('deletion commits completely after the accept began: the accept is refused', async () => {
    const { person, accept } = await invited();
    // Paused before the accept's first write, so the deletion is free to finish.
    const run = await interleave(User, 'updateOne', outcomeOf(accept), remove(person), UNBLOCKED);
    expect(run.finishedWhileOpen).toBe(true);
    expect(run.first.error?.code).toBe('UNAUTHENTICATED');
    await expectAccountGone(person);
  });

  it('the accept starts after the deletion removed the account, before it commits', async () => {
    const { person, accept } = await invited();
    const run = await interleave(User, 'deleteOne', remove(person), accept, { after: true });
    expect(run.finishedWhileOpen).toBe(false);
    expect(run.second.error?.code).toBe('UNAUTHENTICATED');
    await expectAccountGone(person);
  });

  it('the accept starts after the deletion erased the invitation, before it commits', async () => {
    const { person, accept } = await invited();
    const run = await interleave(OrganizationInvite, 'deleteMany', remove(person), accept, {
      after: true,
    });
    expect(run.finishedWhileOpen).toBe(false);
    await expectAccountGone(person); // whichever finally committed first
  });

  it('the deletion starts while the accept is about to commit: it removes the join', async () => {
    const { person, accept } = await invited();
    const run = await interleave(AuditLog, 'create', accept, remove(person));
    expect(run.finishedWhileOpen).toBe(false);
    expect(run.first.role).toBe('RECRUITER');
    expect(run.second?.error).toBeUndefined();
    await expectAccountGone(person);
  });

  it('an old link accepts nothing after the deletion, even for a new account', async () => {
    const { owner } = await makeOrg(ctx);
    const person = await employer(ctx, { email: 'again@example.com' });
    const { token } = await invite(ctx, owner, 'again@example.com');
    await remove(person)();
    const reborn = await employer(ctx, { email: 'again@example.com' });

    await expect(invites.accept(person.id, token)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    await expect(invites.accept(reborn.id, token)).rejects.toMatchObject({
      code: 'TOKEN_INVALID',
    });
    expect(await OrganizationInvite.countDocuments({ tokenHash: sha256(token) })).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Creation: the invited person deletes their account while being invited
// ---------------------------------------------------------------------------

describe('deletion against creating an invitation to the deleted person', () => {
  async function aboutToBeInvited() {
    const { orgId, owner } = await makeOrg(ctx);
    const person = await employer(ctx);
    const create = () =>
      invites.create(owner.id, orgId, { email: person.user.email, role: 'RECRUITER' });
    return { orgId, owner, person, create };
  }

  it.each([
    ['before the deletion cleans up invitations', OrganizationInvite, 'deleteMany'],
    ['after that cleanup, before the account is removed', User, 'deleteOne'],
  ])('an invitation committed %s is still erased', async (_label, Model, method) => {
    const { person, create } = await aboutToBeInvited();
    const run = await interleave(Model, method, remove(person), create, UNBLOCKED);
    // The invitation really did commit inside the open deletion…
    expect(run.finishedWhileOpen).toBe(true);
    expect(run.second.status).toBe('PENDING');
    // …and the deletion did not leave it behind.
    await expectAccountGone(person);
  });

  it('the deletion starts while the invitation is about to commit', async () => {
    const { person, create } = await aboutToBeInvited();
    const run = await interleave(OrganizationInvite, 'create', create, remove(person), {
      after: true,
    });
    expect(run.finishedWhileOpen).toBe(false);
    await expectAccountGone(person);
  });

  it('cannot be created inside a deletion that has already removed the account', async () => {
    const { person, create } = await aboutToBeInvited();
    const run = await interleave(User, 'deleteOne', remove(person), create, { after: true });
    expect(run.finishedWhileOpen).toBe(false);
    // It then runs after the deletion, like any invitation to an address with no
    // account (see the next test): it is created, and belongs to no account.
    expect(run.second.status).toBe('PENDING');
    expect(await User.countDocuments({ _id: person.id })).toBe(0);
    expect(await OrganizationMember.countDocuments({ userId: person.id })).toBe(0);
    await expectConsistentOrganizations();
  });

  it('afterwards the address can be invited like any other without an account', async () => {
    const { person, create } = await aboutToBeInvited();
    await remove(person)();
    expect((await create()).status).toBe('PENDING');
    // Nothing about the old account comes back.
    expect(await User.countDocuments({ email: person.user.email })).toBe(0);
    expect(await OrganizationMember.countDocuments({ userId: person.id })).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Creation: the inviting owner deletes their account while inviting
// ---------------------------------------------------------------------------

describe('deletion against creating an invitation by the deleted person', () => {
  async function inviting() {
    const { orgId, owner } = await makeOrg(ctx);
    await addMember(ctx, orgId, 'OWNER'); // so the deletion is allowed
    const create = () =>
      invites.create(owner.id, orgId, { email: 'friend@example.com', role: 'OWNER' });
    const live = () => OrganizationInvite.countDocuments({ orgId, status: 'PENDING' });
    return { orgId, owner, create, live };
  }

  it('deletion commits completely after the request began: nothing is created', async () => {
    const { owner, create } = await inviting();
    const run = await interleave(User, 'updateOne', outcomeOf(create), remove(owner), UNBLOCKED);
    expect(run.finishedWhileOpen).toBe(true);
    expect(run.first.error?.code).toBe('UNAUTHENTICATED');
    expect(await OrganizationInvite.countDocuments()).toBe(0);
    await expectAccountGone(owner);
  });

  it('the request starts after the deletion removed the account, before it commits', async () => {
    const { owner, create } = await inviting();
    const run = await interleave(User, 'deleteOne', remove(owner), create, { after: true });
    expect(run.finishedWhileOpen).toBe(false);
    expect(run.second.error?.code).toBe('UNAUTHENTICATED');
    expect(await OrganizationInvite.countDocuments()).toBe(0);
    await expectAccountGone(owner);
  });

  it('the request starts after the membership was removed, before the deletion commits', async () => {
    const { owner, create, live } = await inviting();
    // The first audit entry of the deletion is the membership removal.
    const run = await interleave(AuditLog, 'create', remove(owner), create);
    expect(run.finishedWhileOpen).toBe(false);
    expect(run.second.error).toBeDefined();
    expect(await live()).toBe(0);
    await expectAccountGone(owner);
  });

  it('the deletion starts while the invitation is about to commit: it is revoked', async () => {
    const { owner, create, live } = await inviting();
    const run = await interleave(OrganizationInvite, 'create', create, remove(owner), {
      after: true,
    });
    expect(run.finishedWhileOpen).toBe(false);
    expect(await live()).toBe(0);
    await expectAccountGone(owner);
  });
});
