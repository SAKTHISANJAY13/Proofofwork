import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RefreshToken, Session, User } from '@proofwork/shared/models';
import { clearDb, connectTestDb, disconnectTestDb } from './helpers.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const userData = (over = {}) => ({
  email: 'Model@Example.com',
  passwordHash: 'x',
  fullName: 'Model User',
  role: 'STUDENT',
  ...over,
});

describe('User model', () => {
  it('lowercases emails and enforces uniqueness case-insensitively', async () => {
    const u = await User.create(userData());
    expect(u.email).toBe('model@example.com');
    await expect(User.create(userData({ email: 'MODEL@example.com' }))).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('never returns passwordHash unless explicitly selected', async () => {
    await User.create(userData());
    expect((await User.findOne().lean()).passwordHash).toBeUndefined();
    expect((await User.findOne().select('+passwordHash').lean()).passwordHash).toBe('x');
  });

  it('has no DELETED status (R5: deletion is a hard delete)', async () => {
    await expect(User.create(userData({ status: 'DELETED' }))).rejects.toThrow(/status/);
  });

  it('role is immutable once created', async () => {
    const u = await User.create(userData());
    u.role = 'ADMIN';
    await u.save();
    expect((await User.findById(u._id).lean()).role).toBe('STUDENT');
  });
});

describe('Session model', () => {
  it('rejects any update to absoluteExpiresAt (Q2: never extended)', async () => {
    const s = await Session.create({
      userId: (await User.create(userData()))._id,
      absoluteExpiresAt: new Date(Date.now() + 1000),
    });
    await expect(
      Session.updateOne(
        { _id: s._id },
        { $set: { absoluteExpiresAt: new Date(Date.now() + 9e9) } },
      ),
    ).rejects.toThrow(/Immutable/);
    await expect(
      Session.findOneAndUpdate({ _id: s._id }, { absoluteExpiresAt: new Date() }),
    ).rejects.toThrow(/Immutable/);
  });
});

describe('RefreshToken model', () => {
  it('enforces unique token hashes', async () => {
    const base = {
      sessionId: (
        await Session.create({
          userId: (await User.create(userData()))._id,
          absoluteExpiresAt: new Date(Date.now() + 1e6),
        })
      )._id,
      salt: 's',
      generation: 0,
      expiresAt: new Date(Date.now() + 1e6),
    };
    await RefreshToken.create({ ...base, tokenHash: 'h' });
    await expect(RefreshToken.create({ ...base, tokenHash: 'h' })).rejects.toMatchObject({
      code: 11000,
    });
  });
});
