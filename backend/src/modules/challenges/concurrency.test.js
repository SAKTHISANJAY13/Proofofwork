import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AuditLog,
  Challenge,
  ChallengeTestCase,
  ChallengeVersion,
  Skill,
} from '@proofwork/shared/models';
import { buildTestApp, clearDb, connectTestDb, disconnectTestDb } from '../../test/helpers.js';
import { UNBLOCKED, interleave } from '../../test/interleave.js';
import {
  act,
  createDraft,
  makeAdmin,
  newDraft,
  publishableDraft,
  published,
  setupSkills,
  url,
} from '../../test/challenges.js';

/**
 * Admin writes against each other, with the order forced, and publishing against
 * skill retirement. After anything, the stored challenges must still make sense.
 */
beforeAll(connectTestDb);
afterAll(disconnectTestDb);
afterEach(() => vi.restoreAllMocks());

let admin;
let skills;
beforeEach(async () => {
  await clearDb();
  const ctx = buildTestApp();
  skills = await setupSkills();
  admin = await makeAdmin(ctx);
});

/** No dangling or orphaned records, and every pointer matches the version it names. */
async function expectConsistent() {
  const [challenges, versions, records] = await Promise.all([
    Challenge.find().lean(),
    ChallengeVersion.find().lean(),
    ChallengeTestCase.find().lean(),
  ]);
  const referenced = new Set(versions.flatMap((v) => v.tests.map((t) => String(t.testCaseId))));
  expect([...referenced].sort()).toEqual(records.map((r) => String(r._id)).sort());

  const ids = new Set(challenges.map((c) => String(c._id)));
  for (const version of versions) expect(ids.has(String(version.challengeId))).toBe(true);

  for (const challenge of challenges) {
    const mine = versions.filter((v) => String(v.challengeId) === String(challenge._id));
    const draft = mine.filter((v) => v.state === 'DRAFT');
    expect(draft.map((v) => String(v._id))).toEqual(
      challenge.draftVersionId ? [String(challenge.draftVersionId)] : [],
    );
    const done = mine.filter((v) => v.state === 'PUBLISHED').map((v) => v.number);
    expect(mine.map((v) => v.number).sort()).toEqual(mine.map((_v, i) => i + 1));
    expect(challenge.latestVersionNumber).toBe(mine.length);
    if (challenge.status === 'DRAFT') expect(done).toEqual([]);
    else {
      const current = mine.find((v) => String(v._id) === String(challenge.currentVersionId));
      expect(current.state).toBe('PUBLISHED');
      expect(current.number).toBe(Math.max(...done));
    }
  }
}

const edit = (c) => () =>
  admin.client.patch(url(c, '/draft'), { revision: c.revision, title: 'Edited meanwhile' });
const addTest = (c, input) => () =>
  admin.client.post(url(c, '/draft/tests'), {
    revision: c.revision,
    visibility: 'HIDDEN',
    input,
    expectedOutput: 'x',
  });
const removeTest = (c) => () =>
  admin.client.del(url(c, `/draft/tests/${c.draft.tests[0].id}`), { revision: c.revision });
const action = (c, name) => () => act(admin, c, name);
const discard = (c) => () => admin.client.del(url(c, '/draft'), { revision: c.revision });
const remove = (c) => () => admin.client.del(url(c), { revision: c.revision });

const draft = () => publishableDraft(admin, skills);
const live = () => published(admin, skills);
const nextDraft = async () => newDraft(admin, await live());

const PAIRS = [
  ['publish', 'edit', draft, (c) => action(c, 'publish'), edit],
  ['publish', 'publish', draft, (c) => action(c, 'publish'), (c) => action(c, 'publish')],
  ['publish', 'add a test', draft, (c) => action(c, 'publish'), (c) => addTest(c, 'late')],
  ['publish', 'remove a test', nextDraft, (c) => action(c, 'publish'), removeTest],
  ['publish', 'discard', nextDraft, (c) => action(c, 'publish'), discard],
  ['add a test', 'add a test', draft, (c) => addTest(c, 'one'), (c) => addTest(c, 'two')],
  ['start a draft', 'archive', live, (c) => action(c, 'draft'), (c) => action(c, 'archive')],
  ['start a draft', 'start a draft', live, (c) => action(c, 'draft'), (c) => action(c, 'draft')],
  ['edit', 'delete', draft, edit, remove],
  ['publish', 'delete', draft, (c) => action(c, 'publish'), remove],
];
// Every pair in both orders.
const ORDERS = PAIRS.flatMap(([a, b, setup, runA, runB]) =>
  a === b
    ? [[a, b, setup, runA, runB]]
    : [
        [a, b, setup, runA, runB],
        [b, a, setup, runB, runA],
      ],
);

describe('two admin writes from the same revision', () => {
  it.each(ORDERS)(
    '%s holds, %s waits and is then refused',
    async (holder, _other, setup, first, second) => {
      const challenge = await setup();
      // Pause the first one inside its transaction, after its changes: every write
      // ends with an audit entry, except a content edit, which pauses after saving.
      const [Model, method, options] =
        holder === 'edit' ? [ChallengeVersion, 'updateOne', { after: true }] : [AuditLog, 'create'];
      const run = await interleave(Model, method, first(challenge), second(challenge), options);

      expect(run.finishedWhileOpen, 'the second write should wait').toBe(false);
      expect([200, 201, 204], JSON.stringify(run.first.body)).toContain(run.first.status);
      // Refused as out of date, or gone if the first one deleted it.
      expect([409, 404]).toContain(run.second.status);
      expect(['STALE_REVISION', 'NOT_FOUND']).toContain(run.second.body.error.code);
      await expectConsistent();
    },
  );

  it('many at once: exactly one wins, every round', async () => {
    let challenge = await createDraft(admin);
    for (let round = 0; round < 5; round += 1) {
      const results = await Promise.all(
        [1, 2, 3, 4].map((i) => addTest(challenge, `round ${round} writer ${i}`)()),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
      challenge = results.find((r) => r.status === 201).body.data;
      await expectConsistent();
    }
    expect(challenge.draft.tests).toHaveLength(5);
  });
});

describe('publishing against skill retirement', () => {
  const retire = (slug) => () => Skill.updateOne({ slug }, { $set: { status: 'INACTIVE' } });

  it.each(['arrays-hashing', 'dsa'])(
    '%s retired first: the publication is refused',
    async (slug) => {
      const challenge = await draft();
      // Paused just before publishing writes its first skill.
      const run = await interleave(
        Skill,
        'updateOne',
        action(challenge, 'publish'),
        retire(slug),
        UNBLOCKED,
      );
      expect(run.finishedWhileOpen).toBe(true);
      expect(run.first.status).toBe(409);
      expect(run.first.body.error.code).toBe('NOT_PUBLISHABLE');
      expect((await Challenge.findById(challenge.id).lean()).status).toBe('DRAFT');
      await expectConsistent();
    },
  );

  it('publishing writes the skill first: the retirement waits for it', async () => {
    const challenge = await draft();
    const run = await interleave(
      Skill,
      'updateOne',
      action(challenge, 'publish'),
      retire('arrays-hashing'),
      { after: true },
    );
    expect(run.finishedWhileOpen, 'the retirement should wait').toBe(false);
    expect(run.first.status).toBe(200);
    expect((await Skill.findOne({ slug: 'arrays-hashing' }).lean()).status).toBe('INACTIVE');
    // Publication committed first, so the tag stays, as claims do.
    expect((await Challenge.findById(challenge.id).lean()).status).toBe('PUBLISHED');
    await expectConsistent();
  });
});
