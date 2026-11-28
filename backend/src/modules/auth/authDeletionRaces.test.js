import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import {
  AuditLog,
  AuthToken,
  RefreshToken,
  Session,
  StudentProfile,
  User,
} from '@proofwork/shared/models';
import {
  OTHER_STRONG_PASSWORD,
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  seedUser,
  silentLogger,
} from '../../test/helpers.js';
import { UNBLOCKED, interleave, outcomeOf } from '../../test/interleave.js';
import {
  ACCOUNT_DELETION_STEPS,
  createAccountDeletionService,
} from '../users/accountDeletion.service.js';
import { createAuthService } from './auth.service.js';

/**
 * Every authentication operation that writes something linked to a user, against the
 * deletion of that account, with the order forced each time. Calling the services
 * directly stands for a request that was already past its early checks when the
 * deletion began.
 *
 * After a successful deletion there must be no user, session, refresh token or email
 * token left, however the two overlapped.
 */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

const EMAIL = 'racer@example.com';
let ctx;
let auth;
let deletion;
beforeEach(() => {
  ctx = buildTestApp();
  const { env, clock, emailQueue } = ctx;
  auth = createAuthService({ env, clock, emailQueue, logger: silentLogger });
  deletion = createAccountDeletionService({ clock });
});

const meta = { userAgent: 'test', ip: '127.0.0.1' };

/** A signed-in account (so there is a session and refresh token to clean up). */
async function account(options = {}) {
  const person = await seedUser(ctx, { email: EMAIL, role: 'STUDENT', ...options });
  return {
    ...person,
    refreshToken: person.client.cookie('pw_rt'),
    remove:
      (password = STRONG_PASSWORD) =>
      () =>
        deletion.deleteAccount(person.id, { password }),
  };
}

async function databaseText() {
  const collections = await mongoose.connection.db.listCollections().toArray();
  const out = [];
  for (const { name } of collections) {
    out.push(JSON.stringify(await mongoose.connection.db.collection(name).find().toArray()));
  }
  return out.join('\n');
}

/** The database holds only this account's data, so "gone" means nothing is left. */
async function expectNothingLeft(person) {
  expect(await User.countDocuments({ _id: person.id })).toBe(0);
  expect(await Session.countDocuments({ userId: person.id })).toBe(0);
  expect(await RefreshToken.countDocuments()).toBe(0);
  expect(await AuthToken.countDocuments({ userId: person.id })).toBe(0);
  expect(await databaseText()).not.toContain(person.id);
}

/**
 * The two forced orders every operation gets:
 *   - deletionFirst: the operation is paused before its first write while the whole
 *     deletion runs;
 *   - operationFirst: the deletion starts while the operation has written but not
 *     committed, and must wait for it.
 */
async function deletionFirst([Model, method], operation, person) {
  const run = await interleave(Model, method, outcomeOf(operation), person.remove(), UNBLOCKED);
  expect(run.finishedWhileOpen, 'the deletion should not be blocked').toBe(true);
  expect(run.second?.error).toBeUndefined();
  return run.first;
}

async function operationFirst([Model, method], operation, person) {
  const run = await interleave(Model, method, outcomeOf(operation), person.remove(), {
    after: true,
  });
  expect(run.finishedWhileOpen, 'the deletion should wait').toBe(false);
  expect(run.second?.error).toBeUndefined();
  return run.first;
}

/**
 * The operation commits inside a deletion that is already under way, after the
 * deletion has looked for the records it is about to create.
 */
async function insideOpenDeletion(operation, person) {
  const run = await interleave(User, 'deleteOne', person.remove(), outcomeOf(operation), UNBLOCKED);
  expect(run.finishedWhileOpen, 'the operation should commit').toBe(true);
  expect(run.first).toBeUndefined(); // the deletion succeeded
  return run.second;
}

/** The operation is attempted after the deletion removed the user, before it commits. */
async function afterUserRemoved(operation, person) {
  const run = await interleave(User, 'deleteOne', person.remove(), outcomeOf(operation), {
    after: true,
  });
  expect(run.finishedWhileOpen, 'the operation should wait').toBe(false);
  return run.second;
}

describe('sign-in', () => {
  const signIn = () => auth.login({ email: EMAIL, password: STRONG_PASSWORD }, meta);

  it('deletion commits first: sign-in answers like an unknown address', async () => {
    const person = await account();
    const result = await deletionFirst([User, 'updateOne'], signIn, person);
    expect(result.error?.code).toBe('INVALID_CREDENTIALS');
    await expectNothingLeft(person);
  });

  it('sign-in writes first: the deletion waits, then removes the new session', async () => {
    const person = await account();
    const result = await operationFirst([RefreshToken, 'create'], signIn, person);
    expect(result.value.sessionId).toBeDefined();
    await expectNothingLeft(person);
  });

  it('sign-in commits inside an open deletion: the session is still removed', async () => {
    const person = await account();
    await insideOpenDeletion(signIn, person);
    await expectNothingLeft(person);
  });

  it('sign-in after the user was removed is refused', async () => {
    const person = await account();
    const result = await afterUserRemoved(signIn, person);
    expect(result.error?.code).toBe('INVALID_CREDENTIALS');
    await expectNothingLeft(person);
  });
});

describe('change password', () => {
  const change = (person) => () =>
    auth.changePassword(
      person.id,
      { currentPassword: STRONG_PASSWORD, newPassword: OTHER_STRONG_PASSWORD },
      meta,
    );

  it('deletion commits first: refused, and no session appears', async () => {
    const person = await account();
    const result = await deletionFirst([User, 'updateOne'], change(person), person);
    expect(result.error?.code).toBe('UNAUTHENTICATED');
    await expectNothingLeft(person);
  });

  it('the change after the user was removed is refused', async () => {
    const person = await account();
    const result = await afterUserRemoved(change(person), person);
    expect(result.error?.code).toBe('UNAUTHENTICATED');
    await expectNothingLeft(person);
  });
});

describe('resend verification', () => {
  const resend = (person) => () => auth.resendVerification(person.id);
  const unverified = () => account({ verified: false });

  it('deletion commits first: refused, no token and no email', async () => {
    const person = await unverified();
    const result = await deletionFirst([User, 'updateOne'], resend(person), person);
    expect(result.error?.code).toBe('UNAUTHENTICATED');
    expect(ctx.emailQueue.jobs).toHaveLength(0);
    await expectNothingLeft(person);
  });

  it('the resend writes first: the deletion waits, then removes the token', async () => {
    const person = await unverified();
    await operationFirst([AuthToken, 'create'], resend(person), person);
    await expectNothingLeft(person);
  });

  it('the resend commits inside an open deletion: the token is still removed', async () => {
    const person = await unverified();
    await insideOpenDeletion(resend(person), person);
    await expectNothingLeft(person);
  });

  it('the resend after the user was removed is refused', async () => {
    const person = await unverified();
    const result = await afterUserRemoved(resend(person), person);
    expect(result.error?.code).toBe('UNAUTHENTICATED');
    expect(ctx.emailQueue.jobs).toHaveLength(0);
    await expectNothingLeft(person);
  });
});

describe('forgot password', () => {
  const forgot = () => auth.forgotPassword({ email: EMAIL });

  it('deletion commits first: succeeds silently, no token and no email', async () => {
    const person = await account();
    const result = await deletionFirst([User, 'updateOne'], forgot, person);
    expect(result.error).toBeUndefined();
    expect(ctx.emailQueue.jobs).toHaveLength(0);
    await expectNothingLeft(person);
  });

  it('the request writes first: the deletion waits, then removes the token', async () => {
    const person = await account();
    await operationFirst([AuthToken, 'create'], forgot, person);
    await expectNothingLeft(person);
  });

  it('the request commits inside an open deletion: the token is still removed', async () => {
    const person = await account();
    await insideOpenDeletion(forgot, person);
    await expectNothingLeft(person);
  });

  it('the request after the user was removed succeeds silently', async () => {
    const person = await account();
    const result = await afterUserRemoved(forgot, person);
    expect(result.error).toBeUndefined();
    expect(ctx.emailQueue.jobs).toHaveLength(0);
    await expectNothingLeft(person);
  });
});

describe('registering an address that has an unverified account', () => {
  const register = () =>
    auth.register({ email: EMAIL, password: STRONG_PASSWORD, fullName: 'Again', role: 'STUDENT' });

  /** The old account is gone; the registration made a new one, as for any free address. */
  async function expectFreshAccount(person) {
    await vi.waitFor(async () => expect(await User.countDocuments({ _id: person.id })).toBe(0));
    const users = await User.find().lean();
    expect(users).toHaveLength(1);
    expect(users[0].email).toBe(EMAIL);
    expect(String(users[0]._id)).not.toBe(person.id);
    expect(await AuthToken.find().distinct('userId')).toEqual([users[0]._id]);
    expect(await Session.countDocuments()).toBe(0);
    expect(await databaseText()).not.toContain(person.id);
    expect(ctx.emailQueue.jobs.at(-1)).toMatchObject({
      template: 'VERIFY_EMAIL',
      userId: String(users[0]._id),
    });
  }

  it('deletion commits first: the address is free, so a new account is created', async () => {
    const person = await account({ verified: false });
    const result = await deletionFirst([User, 'updateOne'], register, person);
    expect(result.error).toBeUndefined();
    await expectFreshAccount(person);
  });

  it('the registration writes first: the deletion waits and leaves nothing', async () => {
    const person = await account({ verified: false });
    const result = await operationFirst([AuthToken, 'create'], register, person);
    expect(result.error).toBeUndefined();
    await expectNothingLeft(person);
  });

  it('after the user was removed: a new account, nothing attached to the old one', async () => {
    const person = await account({ verified: false });
    const result = await afterUserRemoved(register, person);
    expect(result.error).toBeUndefined();
    await expectFreshAccount(person);
  });
});

describe('refresh', () => {
  const refresh = (person) => () => auth.refresh(person.refreshToken);

  it('deletion commits first: refused, without a false reuse warning', async () => {
    const warn = vi.spyOn(silentLogger, 'warn');
    const person = await account();
    const result = await deletionFirst([RefreshToken, 'updateOne'], refresh(person), person);
    expect(result.error?.code).toBe('REFRESH_INVALID');
    expect(warn).not.toHaveBeenCalled();
    await expectNothingLeft(person);
  });

  it('the rotation writes first: the deletion waits, then removes the successor', async () => {
    const person = await account();
    await operationFirst([Session, 'updateOne'], refresh(person), person);
    await expectNothingLeft(person);
  });

  it('refresh during a deletion is refused at once: sessions are revoked first', async () => {
    const person = await account();
    const run = await interleave(User, 'deleteOne', person.remove(), outcomeOf(refresh(person)), {
      after: true,
    });
    expect(run.second.error?.code).toBe('REFRESH_INVALID');
    await expectNothingLeft(person);
  });
});

// A password reset also consumes a token; it changes the password, so see R7 below.
describe('verify email', () => {
  async function setup() {
    const person = await account({ verified: false });
    await auth.resendVerification(person.id);
    const token = ctx.lastEmailToken('VERIFY_EMAIL');
    return { person, operation: () => auth.verifyEmail({ token }) };
  }

  it('deletion commits first: the link is invalid', async () => {
    const { person, operation } = await setup();
    const result = await deletionFirst([AuthToken, 'findOneAndUpdate'], operation, person);
    expect(result.error?.code).toBe('TOKEN_INVALID');
    await expectNothingLeft(person);
  });

  it('verification writes first: the deletion waits, then removes everything', async () => {
    const { person, operation } = await setup();
    const result = await operationFirst([User, 'updateOne'], operation, person);
    expect(result.error).toBeUndefined();
    await expectNothingLeft(person);
  });

  it('after the user was removed the link is invalid', async () => {
    const { person, operation } = await setup();
    const result = await afterUserRemoved(operation, person);
    expect(result.error?.code).toBe('TOKEN_INVALID');
    await expectNothingLeft(person);
  });
});

describe('sign-out', () => {
  it('during a deletion succeeds and leaves nothing', async () => {
    const person = await account();
    const signOut = () => auth.logout({ refreshToken: person.refreshToken });
    const run = await interleave(User, 'deleteOne', person.remove(), outcomeOf(signOut), {
      after: true,
    });
    expect(run.second.error).toBeUndefined();
    await expectNothingLeft(person);
  });
});

/**
 * R7 (auth-design §7.1): whichever commits first wins.
 *   - A password change or reset that commits before the deletion does cancels it:
 *     nothing is deleted, and the new password must be confirmed.
 *   - Once the deletion has committed, the change or reset can't happen.
 */
describe('R7: a password change or reset against a deletion', () => {
  const change = (person) => () =>
    auth.changePassword(
      person.id,
      { currentPassword: STRONG_PASSWORD, newPassword: OTHER_STRONG_PASSWORD },
      meta,
    );
  async function reset() {
    await auth.forgotPassword({ email: EMAIL });
    const token = ctx.lastEmailToken('RESET_PASSWORD');
    return () => auth.resetPassword({ token, newPassword: OTHER_STRONG_PASSWORD });
  }
  const prepare = (label, person) => (label === 'change' ? change(person) : reset());

  /** An account with data of its own, so a cancelled deletion can be seen to keep it. */
  async function setup(label) {
    const person = await account();
    await StudentProfile.create({ userId: person.id, headline: 'Still here' });
    return { person, operation: await prepare(label, person) };
  }

  const revokedByDeletion = () => Session.countDocuments({ revokeReason: 'ACCOUNT_DELETED' });

  const CHANGED = { reason: 'PASSWORD_CHANGED' };

  /**
   * Nothing was deleted or recorded as deleted, the old password no longer deletes,
   * and confirming the new one does. `details` says why it was refused: only a deletion
   * that had already accepted the password reports that it changed.
   */
  async function expectCancelled(person, outcome, details = CHANGED) {
    expect(outcome.error).toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 });
    expect(outcome.error.details ?? null).toEqual(details);
    expect(await User.countDocuments({ _id: person.id })).toBe(1);
    expect(await StudentProfile.countDocuments({ userId: person.id })).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'ACCOUNT_DELETED' })).toBe(0);
    // From here the old password is simply wrong.
    await expect(person.remove()()).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
      details: undefined,
    });

    await person.remove(OTHER_STRONG_PASSWORD)();
    expect(await StudentProfile.countDocuments()).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'ACCOUNT_DELETED' })).toBe(1);
    await expectNothingLeft(person);
  }

  describe.each(['change', 'reset'])('the %s commits first: the deletion is refused', (label) => {
    it('before the password check', async () => {
      const { person, operation } = await setup(label);
      await operation();
      const outcome = await outcomeOf(person.remove())();
      // The deletion never accepted this password: it is just incorrect.
      await expectCancelled(person, outcome, null);
    });

    it('after the password check, before sessions are revoked: none are revoked', async () => {
      const { person, operation } = await setup(label);
      // The deletion's first write to the account is the one guarding the revocation.
      const run = await interleave(
        User,
        'updateOne',
        outcomeOf(person.remove()),
        outcomeOf(operation),
        UNBLOCKED,
      );
      expect(run.finishedWhileOpen).toBe(true);
      expect(run.second.error).toBeUndefined();
      expect(await revokedByDeletion()).toBe(0);
      // A password change keeps the device that made it signed in.
      expect(await Session.countDocuments({ revokedAt: null })).toBe(label === 'change' ? 1 : 0);
      await expectCancelled(person, run.first);
    });

    it('after sessions are revoked, before anything is removed', async () => {
      const { person, operation } = await setup(label);
      const run = await interleave(
        RefreshToken,
        'deleteMany',
        outcomeOf(person.remove()),
        outcomeOf(operation),
        UNBLOCKED,
      );
      expect(run.finishedWhileOpen).toBe(true);
      expect(run.second.error).toBeUndefined();
      await expectCancelled(person, run.first);
    });

    it('while the deletion transaction has already removed other data', async () => {
      const { person, operation } = await setup(label);
      // The latest point each can still commit: a change writes only the account and
      // sessions, a reset also needs its email token.
      const [Model, method] = label === 'change' ? [User, 'deleteOne'] : [AuthToken, 'deleteMany'];
      const run = await interleave(
        Model,
        method,
        outcomeOf(person.remove()),
        outcomeOf(operation),
        UNBLOCKED,
      );
      expect(run.finishedWhileOpen).toBe(true);
      expect(run.second.error).toBeUndefined();
      await expectCancelled(person, run.first);
    });

    it('having written but not yet committed when the deletion starts', async () => {
      const { person, operation } = await setup(label);
      const run = await interleave(
        User,
        'updateOne',
        outcomeOf(operation),
        outcomeOf(person.remove()),
        { after: true },
      );
      expect(run.finishedWhileOpen, 'the deletion should wait').toBe(false);
      expect(run.first.error).toBeUndefined();
      await expectCancelled(person, run.second);
    });
  });

  describe.each([
    ['change', 'UNAUTHENTICATED', [User, 'updateOne']],
    ['reset', 'TOKEN_INVALID', [AuthToken, 'findOneAndUpdate']],
  ])('the deletion commits first: the %s does not happen', (label, code, firstWrite) => {
    it('although it started before the deletion', async () => {
      const { person, operation } = await setup(label);
      const result = await deletionFirst(firstWrite, operation, person);
      expect(result.error?.code).toBe(code);
      await expectNothingLeft(person);
    });

    it('when attempted after the account was removed, before the commit', async () => {
      const { person, operation } = await setup(label);
      const result = await afterUserRemoved(operation, person);
      expect(result.error?.code).toBe(code);
      await expectNothingLeft(person);
    });
  });

  it('over HTTP: 401, signed out, then a fresh confirmation deletes the account', async () => {
    const { person, operation } = await setup('reset');
    const remove = (client, password) =>
      client.del('/api/users/me', { password, confirm: 'DELETE' });
    const run = await interleave(
      AuthToken,
      'deleteMany',
      () => remove(person.client, STRONG_PASSWORD),
      outcomeOf(operation),
      UNBLOCKED,
    );
    expect(run.first.status).toBe(401);
    expect(run.first.body.error).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: expect.stringContaining('password changed'),
      details: CHANGED,
    });
    expect((await person.client.get('/api/auth/me')).status).toBe(401);

    const again = await createClient(ctx.app).init();
    await again.post('/api/auth/login', { email: EMAIL, password: OTHER_STRONG_PASSWORD });
    expect((await remove(again, OTHER_STRONG_PASSWORD)).status).toBe(204);
    await expectNothingLeft(person);
  });
});

/** Only one deletion of an account can succeed; any other finds no account to delete. */
describe('two deletions of one account', () => {
  const GONE = { code: 'UNAUTHENTICATED', status: 401 };

  async function setup() {
    const person = await account();
    await StudentProfile.create({ userId: person.id, headline: 'Mine' });
    return person;
  }

  /** One succeeded, the other was told there is no account, and it happened once. */
  async function expectOnlyOne(person, winner, loser) {
    expect(winner.error).toBeUndefined();
    expect(loser.error).toMatchObject(GONE);
    expect(await AuditLog.countDocuments({ action: 'ACCOUNT_DELETED' })).toBe(1);
    expect(await StudentProfile.countDocuments()).toBe(0);
    await expectNothingLeft(person);
  }

  it.each([
    ['before it revokes any session', User, 'updateOne'],
    ['after it revoked the sessions, before it removes anything', RefreshToken, 'deleteMany'],
  ])('the one that commits first wins: the other is paused %s', async (_when, Model, method) => {
    const person = await setup();
    const run = await interleave(
      Model,
      method,
      outcomeOf(person.remove()),
      outcomeOf(person.remove()),
      UNBLOCKED,
    );
    expect(run.finishedWhileOpen).toBe(true);
    await expectOnlyOne(person, run.second, run.first);
  });

  it('a second one waits for a first that has removed the account but not committed', async () => {
    const person = await setup();
    const run = await interleave(
      User,
      'deleteOne',
      outcomeOf(person.remove()),
      outcomeOf(person.remove()),
      { after: true },
    );
    expect(run.finishedWhileOpen, 'the second should wait').toBe(false);
    await expectOnlyOne(person, run.first, run.second);
  });

  // Here either may commit first, so only the invariant is checked.
  it('overlapping halfway through the transaction: exactly one succeeds', async () => {
    const person = await setup();
    const run = await interleave(
      User,
      'deleteOne',
      outcomeOf(person.remove()),
      outcomeOf(person.remove()),
    );
    const [winner, loser] = run.first.error ? [run.second, run.first] : [run.first, run.second];
    await expectOnlyOne(person, winner, loser);
  });

  it('if the first rolls back, the one waiting on it succeeds', async () => {
    const person = await setup();
    const failing = createAccountDeletionService({
      clock: ctx.clock,
      steps: [
        ...ACCOUNT_DELETION_STEPS.filter((step) => step.name !== 'user'),
        {
          name: 'failure',
          run: () => {
            throw new Error('step failed');
          },
        },
      ],
    });
    const run = await interleave(
      RefreshToken,
      'deleteMany',
      outcomeOf(() => failing.deleteAccount(person.id, { password: STRONG_PASSWORD })),
      outcomeOf(person.remove()),
      { after: true },
    );
    expect(run.finishedWhileOpen, 'the second should wait').toBe(false);
    expect(run.first.error?.message).toBe('step failed');
    expect(run.second.error).toBeUndefined();
    expect(await AuditLog.countDocuments({ action: 'ACCOUNT_DELETED' })).toBe(1);
    await expectNothingLeft(person);
  });

  it.each([
    ['before the first revokes the session', User, 'updateOne', [401, 204]],
    ['after the first revoked the session', RefreshToken, 'deleteMany', [204, 401]],
  ])('over HTTP, sent %s: one 204 and one 401', async (_when, Model, method, statuses) => {
    const person = await setup();
    const otherDevice = await createClient(ctx.app).init();
    await otherDevice.post('/api/auth/login', { email: EMAIL, password: STRONG_PASSWORD });
    const remove = (client) => () =>
      client.del('/api/users/me', { password: STRONG_PASSWORD, confirm: 'DELETE' });

    const run = await interleave(
      Model,
      method,
      remove(person.client),
      remove(otherDevice),
      UNBLOCKED,
    );

    const responses = [run.first, run.second];
    expect(responses.map((r) => r.status)).toEqual(statuses);
    expect(responses.find((r) => r.status === 401).body.error.code).toBe('UNAUTHENTICATED');
    expect(await AuditLog.countDocuments({ action: 'ACCOUNT_DELETED' })).toBe(1);
    await expectNothingLeft(person);
  });
});

// The same guard also orders sign-in and password changes against each other.
describe('sign-in and password changes', () => {
  const oldSignIn = () => auth.login({ email: EMAIL, password: STRONG_PASSWORD }, meta);
  const liveSessions = () => Session.countDocuments({ revokedAt: null });

  async function resetLink() {
    await auth.forgotPassword({ email: EMAIL });
    const token = ctx.lastEmailToken('RESET_PASSWORD');
    return () => auth.resetPassword({ token, newPassword: OTHER_STRONG_PASSWORD });
  }

  it('a reset that commits during a sign-in with the old password refuses it', async () => {
    await account();
    const reset = await resetLink();
    const run = await interleave(User, 'updateOne', outcomeOf(oldSignIn), reset, UNBLOCKED);
    expect(run.finishedWhileOpen).toBe(true);
    expect(run.first.error?.code).toBe('INVALID_CREDENTIALS');
    expect(await liveSessions()).toBe(0);
  });

  it('a reset that starts during a sign-in revokes the session it creates', async () => {
    await account();
    const reset = await resetLink();
    const run = await interleave(RefreshToken, 'create', outcomeOf(oldSignIn), reset, {
      after: true,
    });
    expect(run.finishedWhileOpen).toBe(false);
    expect(run.second?.error).toBeUndefined();
    expect(await liveSessions()).toBe(0);
  });

  it('two changes from the same old password: only the first applies', async () => {
    const person = await account();
    const change = (newPassword) => () =>
      auth.changePassword(person.id, { currentPassword: STRONG_PASSWORD, newPassword }, meta);
    const run = await interleave(
      User,
      'updateOne',
      outcomeOf(change('a completely different phrase')),
      change(OTHER_STRONG_PASSWORD),
      UNBLOCKED,
    );
    expect(run.finishedWhileOpen).toBe(true);
    expect(run.first.error?.code).toBe('INVALID_CREDENTIALS');
    expect(await liveSessions()).toBe(1);
    await expect(
      auth.login({ email: EMAIL, password: OTHER_STRONG_PASSWORD }, meta),
    ).resolves.toBeTruthy();
  });
});
