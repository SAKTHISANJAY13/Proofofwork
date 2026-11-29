import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import {
  AuditLog,
  Challenge,
  ChallengeTestCase,
  ChallengeVersion,
  Skill,
} from '@proofwork/shared/models';
import { buildTestApp, clearDb, connectTestDb, disconnectTestDb } from '../../test/helpers.js';
import {
  ADMIN,
  COMPLETE,
  act,
  addTest,
  createDraft,
  editDraft,
  expectData,
  frozenCopy,
  get,
  makeAdmin,
  newDraft,
  publish,
  publishableDraft,
  published,
  setupSkills,
  url,
} from '../../test/challenges.js';

/** Publishing, versions, discarding, archiving and deleting (A6–A10). */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);

let ctx;
let admin;
let skills;
beforeEach(async () => {
  await clearDb();
  ctx = buildTestApp();
  skills = await setupSkills();
  admin = await makeAdmin(ctx);
});

const refused = (res, code) => {
  expect(res.status, JSON.stringify(res.body)).toBe(409);
  expect(res.body.error.code).toBe(code);
};
const remove = (challenge, path = '') =>
  admin.client.del(url(challenge, path), { revision: challenge.revision });
const discard = async (challenge) => expectData(remove(challenge, '/draft'));

/** Replace the first test, remove the second and add another: every kind of change. */
async function rewriteTests(challenge) {
  const [first, second] = challenge.draft.tests.map((t) => t.id);
  let next = await expectData(
    admin.client.put(url(challenge, `/draft/tests/${first}`), {
      revision: challenge.revision,
      visibility: 'PUBLIC',
      input: '2 2\n',
      expectedOutput: '4\n',
    }),
  );
  next = await expectData(
    admin.client.del(url(next, `/draft/tests/${second}`), { revision: next.revision }),
  );
  return addTest(admin, next, { input: '50 50\n', expectedOutput: '100\n' });
}

describe('publishing', () => {
  it('makes the draft the current, published version', async () => {
    const draft = await publishableDraft(admin, skills);
    expect(draft.publishIssues).toEqual([]);
    const done = await publish(admin, draft, { changeNote: 'First release' });
    expect(done).toMatchObject({
      status: 'PUBLISHED',
      currentVersion: 1,
      draftVersion: null,
      draft: null,
      publishIssues: null,
      current: { number: 1, state: 'PUBLISHED', changeNote: 'First release', validatedAt: null },
      versions: [{ number: 1, state: 'PUBLISHED' }],
    });
    expect(done.publishedAt).toBe(ctx.clock.now().toISOString());
    expect(done.current.publishedAt).toBe(done.publishedAt);
  });

  it('lists everything still missing, and refuses', async () => {
    const draft = await createDraft(admin);
    expect(draft.publishIssues.map((i) => i.path)).toEqual([
      'statement',
      'inputFormat',
      'outputFormat',
      'constraints',
      'topicIds',
      'tests',
      'tests',
    ]);
    const res = await act(admin, draft, 'publish');
    refused(res, 'NOT_PUBLISHABLE');
    expect(res.body.error.details).toEqual(draft.publishIssues);
    expect((await get(admin, draft)).status).toBe('DRAFT');
    expect((await get(admin, draft)).revision).toBe(draft.revision);
  });

  it.each([
    ...['statement', 'inputFormat', 'outputFormat', 'constraints'].map((field) => [
      field,
      field,
      (draft) => editDraft(admin, draft, { [field]: '' }),
    ]),
    ['a topic', 'topicIds', (draft) => editDraft(admin, draft, { topicIds: [] })],
    ...['PUBLIC', 'HIDDEN'].map((visibility) => [
      `a ${visibility.toLowerCase()} test`,
      'tests',
      (draft) =>
        expectData(
          admin.client.del(
            url(
              draft,
              `/draft/tests/${draft.draft.tests.find((t) => t.visibility === visibility).id}`,
            ),
            { revision: draft.revision },
          ),
        ),
    ]),
  ])('needs %s', async (_label, path, takeAway) => {
    const draft = await takeAway(await publishableDraft(admin, skills));
    expect(draft.publishIssues.map((i) => i.path)).toEqual([path]);
    refused(await act(admin, draft, 'publish'), 'NOT_PUBLISHABLE');
  });

  it.each(['arrays-hashing', 'dsa'])('refuses once %s is retired', async (slug) => {
    const draft = await publishableDraft(admin, skills);
    await Skill.updateOne({ slug }, { status: 'INACTIVE' });
    const res = await act(admin, draft, 'publish');
    refused(res, 'NOT_PUBLISHABLE');
    expect(res.body.error.details).toContainEqual({
      path: 'topicIds',
      message: 'Remove retired skills.',
    });
  });

  it('refuses without the umbrella skill, if the skill list was never loaded', async () => {
    await Skill.deleteOne({ slug: 'dsa' });
    const draft = await publishableDraft(admin, skills);
    expect(draft.publishIssues).toEqual([
      expect.objectContaining({ message: expect.stringContaining('load the skill list') }),
    ]);
  });

  it('needs a draft, a current revision and a short change note', async () => {
    const draft = await publishableDraft(admin, skills);
    refused(await act(admin, { ...draft, revision: 1 }, 'publish'), 'STALE_REVISION');
    const long = await act(admin, draft, 'publish', { changeNote: 'x'.repeat(501) });
    expect(long.status).toBe(400);
    const done = await publish(admin, draft);
    refused(await act(admin, done, 'publish'), 'CONFLICT');
  });
});

describe('versions', () => {
  it('a new draft copies the published version, sharing its test records', async () => {
    const v1 = await published(admin, skills, {
      referenceSolution: { language: 'cpp17', sourceCode: 'int main() {}' },
    });
    const next = await newDraft(admin, v1);
    expect(next).toMatchObject({
      status: 'PUBLISHED',
      currentVersion: 1,
      draftVersion: 2,
      draft: {
        number: 2,
        state: 'DRAFT',
        title: v1.current.title,
        statement: v1.current.statement,
        skills: v1.current.skills,
        limits: v1.current.limits,
        referenceSolution: v1.current.referenceSolution,
        changeNote: null,
        publishedAt: null,
      },
    });
    expect(next.draft.tests).toEqual(v1.current.tests);
    expect(await ChallengeTestCase.countDocuments()).toBe(2); // nothing duplicated
  });

  it('publishing later versions leaves earlier ones byte for byte as they were', async () => {
    const v1 = await published(admin, skills);
    const original = await frozenCopy(v1.id, 1);
    const originalView = await expectData(admin.client.get(url(v1, '/versions/1')));

    let draft = await newDraft(admin, v1);
    draft = await editDraft(admin, draft, {
      title: 'Add Two Numbers',
      statement: 'A different statement.',
      topicIds: [skills.strings.id],
      limits: { timeLimitMs: 3000, memoryLimitMb: 64 },
    });
    draft = await rewriteTests(draft);
    expect(await frozenCopy(v1.id, 1)).toBe(original);
    const v2 = await publish(admin, draft, { changeNote: 'New tests' });
    expect(await frozenCopy(v1.id, 1)).toBe(original);
    const frozenV2 = await frozenCopy(v1.id, 2);

    // And a third, replacing what is left of the second.
    const v3 = await publish(admin, await rewriteTests(await newDraft(admin, v2)));
    expect(await frozenCopy(v1.id, 1)).toBe(original);
    expect(await frozenCopy(v1.id, 2)).toBe(frozenV2);
    expect(v3.versions.map((v) => [v.number, v.state])).toEqual([
      [3, 'PUBLISHED'],
      [2, 'PUBLISHED'],
      [1, 'PUBLISHED'],
    ]);
    expect(await expectData(admin.client.get(url(v1, '/versions/1')))).toEqual(originalView);
    for (const test of originalView.tests) {
      const full = await admin.client.get(url(v1, `/versions/1/tests/${test.id}`));
      expect(full.status).toBe(200);
    }
  });

  it('a draft shows in no list field until it is published', async () => {
    const v1 = await published(admin, skills);
    const draft = await editDraft(admin, await newDraft(admin, v1), {
      title: 'Renamed in the draft',
      topicIds: [skills.strings.id],
    });
    expect(draft.title).toBe(v1.title);
    expect(draft.skills).toEqual(v1.skills);
    expect((await Challenge.findById(v1.id).lean()).listing.titleKey).toBe('sum two numbers');

    const v2 = await publish(admin, draft);
    expect(v2.title).toBe('Renamed in the draft');
    expect(v2.skills.map((s) => s.slug)).toEqual(['strings', 'dsa']);
    expect(v2.publishedAt).toBe(v1.publishedAt); // first publication
  });

  it('the address and difficulty are fixed once published', async () => {
    const draft = await newDraft(admin, await published(admin, skills));
    for (const change of [{ slug: 'new-address' }, { difficulty: 'HARD' }]) {
      const res = await admin.client.patch(url(draft, '/draft'), {
        revision: draft.revision,
        ...change,
      });
      refused(res, 'CONFLICT');
    }
    // Sending what it already is isn't a change.
    await editDraft(admin, draft, { slug: draft.slug, difficulty: 'EASY' });
  });

  it('only a published challenge without a draft can start one', async () => {
    const draft = await createDraft(admin);
    refused(await act(admin, draft, 'draft'), 'CONFLICT');
    const next = await newDraft(admin, await published(admin, skills, { title: 'Second one' }));
    refused(await act(admin, next, 'draft'), 'CONFLICT');
    expect(await ChallengeVersion.countDocuments({ challengeId: next.id })).toBe(2);
  });

  it('answers 404 for a version that does not exist, 400 for a bad number', async () => {
    const v1 = await published(admin, skills);
    expect((await admin.client.get(url(v1, '/versions/2'))).status).toBe(404);
    expect((await admin.client.get(url(v1, '/versions/0'))).status).toBe(400);
    expect((await admin.client.get(url(v1, '/versions/latest'))).status).toBe(400);
  });
});

describe('discarding a draft', () => {
  it('removes the draft and only the records nothing else uses', async () => {
    const v1 = await published(admin, skills);
    const original = await frozenCopy(v1.id, 1);
    const draft = await rewriteTests(await newDraft(admin, v1));
    expect(await ChallengeTestCase.countDocuments()).toBe(4);

    const after = await discard(draft);
    expect(after).toMatchObject({ draftVersion: null, currentVersion: 1, draft: null });
    expect(await ChallengeVersion.countDocuments()).toBe(1);
    expect(await ChallengeTestCase.countDocuments()).toBe(2);
    expect(await frozenCopy(v1.id, 1)).toBe(original);
    // The unused number is used again.
    expect((await newDraft(admin, after)).draft.number).toBe(2);
  });

  it('is not possible for the only version, or without a draft', async () => {
    refused(await remove(await createDraft(admin), '/draft'), 'CONFLICT');
    refused(await remove(await published(admin, skills, { title: 'Other' }), '/draft'), 'CONFLICT');
    expect(await ChallengeVersion.countDocuments()).toBe(2);
  });
});

describe('archiving', () => {
  it('keeps every version and test, and cannot be undone', async () => {
    const v2 = await publish(admin, await newDraft(admin, await published(admin, skills)));
    const copies = [await frozenCopy(v2.id, 1), await frozenCopy(v2.id, 2)];
    const archived = await expectData(act(admin, v2, 'archive'));
    expect(archived).toMatchObject({
      status: 'ARCHIVED',
      currentVersion: 2,
      archivedAt: ctx.clock.now().toISOString(),
    });
    expect([await frozenCopy(v2.id, 1), await frozenCopy(v2.id, 2)]).toEqual(copies);

    for (const res of [
      await act(admin, archived, 'draft'),
      await act(admin, archived, 'publish'),
      await act(admin, archived, 'archive'),
      await remove(archived, '/draft'),
      await remove(archived),
      await admin.client.patch(url(archived, '/draft'), {
        revision: archived.revision,
        title: 'Changed',
      }),
    ]) {
      refused(res, 'CONFLICT');
    }
    expect(await ChallengeVersion.countDocuments()).toBe(2);
  });

  it('needs a published challenge with no draft waiting', async () => {
    refused(await act(admin, await createDraft(admin), 'archive'), 'CONFLICT');
    const draft = await newDraft(admin, await published(admin, skills, { title: 'Other' }));
    const res = await act(admin, draft, 'archive');
    refused(res, 'CONFLICT');
    expect(res.body.error.message).toContain('draft');
    await expectData(act(admin, await discard(draft), 'archive'));
  });
});

describe('deleting', () => {
  it('removes a never-published challenge with its draft and tests, keeping the audit', async () => {
    const keep = await published(admin, skills, { title: 'Kept' });
    const draft = await publishableDraft(admin, skills);
    expect((await remove(draft)).status).toBe(204);

    expect((await admin.client.get(url(draft))).status).toBe(404);
    const id = new mongoose.Types.ObjectId(draft.id);
    expect(await Challenge.countDocuments({ _id: id })).toBe(0);
    expect(await ChallengeVersion.countDocuments({ challengeId: id })).toBe(0);
    expect(await ChallengeTestCase.countDocuments({ challengeId: id })).toBe(0);
    expect(await ChallengeTestCase.countDocuments({ challengeId: keep.id })).toBe(2);
    expect(await AuditLog.countDocuments({ targetId: id, action: 'CHALLENGE_DELETED' })).toBe(1);
    // The address is free again.
    expect((await createDraft(admin)).slug).toBe('sum-two-numbers');
  });

  it('is refused once published, even with a new draft open', async () => {
    const v1 = await published(admin, skills);
    refused(await remove(v1), 'CONFLICT');
    refused(await remove(await newDraft(admin, v1)), 'CONFLICT');
    expect(await ChallengeVersion.countDocuments()).toBe(2);
  });

  it('needs the current revision and an existing challenge', async () => {
    const draft = await publishableDraft(admin, skills);
    refused(await remove({ ...draft, revision: 1 }), 'STALE_REVISION');
    const missing = await admin.client.del(`${ADMIN}/0123456789abcdef01234567`, { revision: 1 });
    expect(missing.status).toBe(404);
    expect((await admin.client.del(url(draft))).status).toBe(400);
  });
});

describe('records', () => {
  it('the history tells the whole story, newest first', async () => {
    let challenge = await published(admin, skills);
    ctx.clock.advance(1000);
    challenge = await newDraft(admin, challenge);
    ctx.clock.advance(1000);
    challenge = await discard(challenge);
    ctx.clock.advance(1000);
    challenge = await expectData(act(admin, challenge, 'archive'));
    expect(challenge.history.map((h) => [h.action, h.version])).toEqual([
      ['CHALLENGE_ARCHIVED', 1],
      ['CHALLENGE_DRAFT_DISCARDED', 2],
      ['CHALLENGE_VERSION_CREATED', 2],
      ['CHALLENGE_PUBLISHED', 1],
      ['CHALLENGE_TESTS_CHANGED', 1],
      ['CHALLENGE_TESTS_CHANGED', 1],
      ['CHALLENGE_CREATED', 1],
    ]);
  });

  it('no challenge collection holds a user id, so account deletion has nothing to do', async () => {
    await publish(admin, await newDraft(admin, await published(admin, skills, COMPLETE)));
    for (const name of ['challenges', 'challengeversions', 'challengetestcases']) {
      const documents = await mongoose.connection.db.collection(name).find().toArray();
      expect(documents.length, name).toBeGreaterThan(0);
      expect(JSON.stringify(documents), name).not.toContain(admin.id);
    }
  });
});
