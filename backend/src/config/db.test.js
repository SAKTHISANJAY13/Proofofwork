import { afterEach, describe, expect, inject, it, vi } from 'vitest';
import { modelsMissingIndexes } from '@proofwork/shared/indexes';
import mongoose from 'mongoose';
// Order matters: db.js turns query buffering off before any model is compiled, which
// is how the real server loads them.
import { connectDb, prepareIndexes } from './db.js';
import * as models from '@proofwork/shared/models';

const { Challenge, Submission, User } = models;

const uri = (name) => {
  const url = new URL(inject('mongoUri'));
  url.pathname = `/${name}`;
  return url.toString();
};

function recordingLogger() {
  const lines = [];
  const record = (level) => (details, message) => lines.push({ level, details, message });
  return { lines, info: record('info'), warn: record('warn'), error: record('error') };
}

const names = async (model) =>
  (await model.collection.indexes().catch(() => []))
    .map((i) => i.name)
    .filter((n) => n !== '_id_')
    .sort();

afterEach(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe('index preparation (P7-13)', () => {
  // Must run first: the automatic attempt happens once, when a model is compiled.
  it('Mongoose’s own attempt builds nothing; connectDb in development builds everything', async () => {
    await mongoose.connect(uri('idx_auto'), { autoIndex: true });
    await Promise.all(Object.values(models).map((m) => m.init().catch(() => {})));
    expect(await names(Submission)).toEqual([]);
    expect(await names(User)).toEqual([]);
    await mongoose.disconnect();

    const logger = recordingLogger();
    await connectDb(uri('idx_dev'), logger, { autoIndex: true });
    for (const model of Object.values(models)) {
      expect((await model.diffIndexes()).toCreate, model.modelName).toEqual([]);
    }
    expect(await names(Submission)).toContain('studentId_1_requestId_1');
    expect(await names(Submission)).toContain('retryOf_1');
    expect(logger.lines.filter((l) => l.level !== 'info')).toEqual([]);
  });

  it('in production creates nothing and reports what is missing', async () => {
    const logger = recordingLogger();
    await connectDb(uri('idx_prod'), logger, { autoIndex: false });
    expect(await mongoose.connection.db.listCollections().toArray()).toEqual([]);
    const reported = logger.lines.filter((l) => l.level === 'warn').map((l) => l.details.model);
    expect(reported).toEqual(expect.arrayContaining(['User', 'Challenge', 'Submission']));
  });

  it('in production tells the caller which indexes are missing, and nothing once built (F12)', async () => {
    const missing = vi.fn();
    await connectDb(uri('idx_gate'), recordingLogger(), {
      autoIndex: false,
      onIndexesMissing: missing,
    });
    expect(missing).toHaveBeenCalledTimes(1);
    expect(missing.mock.calls[0][0]).toEqual(expect.arrayContaining(['User', 'Submission']));

    await prepareIndexes(recordingLogger(), { create: true });
    expect(await modelsMissingIndexes(Object.values(models))).toEqual([]);

    await User.collection.dropIndex('email_1');
    expect(await modelsMissingIndexes(Object.values(models))).toEqual(['User']);
  });

  it('treats indexes that cannot be read as missing', async () => {
    const unreadable = {
      modelName: 'User',
      diffIndexes: async () => {
        throw new Error('no access');
      },
    };
    expect(await modelsMissingIndexes([unreadable])).toEqual(['User']);
  });

  it('never drops or replaces an index that differs, and still builds the rest', async () => {
    await mongoose.connect(uri('idx_conflict'), { autoIndex: false });
    // Same keys as the schema's unique index, but not unique; plus one nobody declares.
    await Challenge.collection.createIndex({ slug: 1 });
    await Challenge.collection.createIndex({ latestVersionNumber: 1 }, { name: 'by_hand' });
    const logger = recordingLogger();

    await prepareIndexes(logger, { create: true });

    const indexes = await Challenge.collection.indexes();
    expect(indexes.find((i) => i.name === 'slug_1').unique).toBeUndefined();
    expect(indexes.map((i) => i.name)).toContain('by_hand');
    expect(indexes.map((i) => i.name)).toContain('createdAt_-1__id_-1');
    expect(await names(Submission)).toContain('studentId_1_requestId_1');
    expect(logger.lines.map((l) => l.details.model)).toEqual(['Challenge']);
  });

  it('reports data that breaks a unique index without logging the data', async () => {
    await mongoose.connect(uri('idx_duplicates'), { autoIndex: false });
    await User.collection.insertMany([
      { email: 'twice@example.com' },
      { email: 'twice@example.com' },
    ]);
    const logger = recordingLogger();

    await prepareIndexes(logger, { create: true });

    expect(logger.lines).toEqual([
      {
        level: 'error',
        details: { model: 'User', code: 'DuplicateKey' },
        message: expect.stringContaining('db:indexes'),
      },
    ]);
    expect(JSON.stringify(logger.lines)).not.toContain('twice@example.com');
    expect(await User.collection.countDocuments()).toBe(2);
  });
});
