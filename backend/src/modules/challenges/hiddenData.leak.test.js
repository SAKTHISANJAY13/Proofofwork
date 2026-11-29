import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Challenge,
  ChallengeTestCase,
  ChallengeVersion,
  OrganizationMember,
  User,
} from '@proofwork/shared/models';
import { createLogger } from '../../config/logger.js';
import {
  buildTestApp,
  connectTestDb,
  createClient,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';
import {
  ADMIN,
  COMPLETE,
  act,
  addTest,
  createDraft,
  editDraft,
  expectData,
  makeAdmin,
  newDraft,
  publish,
  setupSkills,
  url,
} from '../../test/challenges.js';
import { makeOrg } from '../../test/organizations.js';

/**
 * THE LEAK TEST (testing-strategy, scenario 14). Everything a non-admin must never
 * see is planted with a marker; then every endpoint is called by every kind of caller,
 * and no response or log line may contain a marker or the id of a hidden record.
 *
 * LATER PHASES: add each new student or employer endpoint to `requestsFor`.
 */
const NEVER = {
  hidden: 'zqHIDDENzq', // hidden test inputs and outputs
  secret: 'zqSECRETzq', // reference solutions
  draft: 'zqDRAFTzq', // anything unpublished
  archived: 'zqARCHIVEDzq', // anything about an archived challenge
  old: 'zqOLDzq', // content of a version that has been replaced
};
const VISIBLE = 'zqVISIBLEzq'; // the current published content: the positive control

const logLines = [];
const logger = createLogger({
  level: 'trace',
  destination: new Writable({
    write(chunk, _encoding, done) {
      logLines.push(chunk.toString());
      done();
    },
  }),
});

let ctx;
let admin;
const people = {};
const ids = {};

const reference = (tag) => ({ language: 'cpp17', sourceCode: `// ${NEVER.secret} ${tag}` });

/** A draft whose public parts say `shown` and whose hidden parts are marked. */
async function plant(skills, { slug, title, shown }) {
  let draft = await createDraft(admin, {
    ...COMPLETE,
    slug,
    title: `${title} ${shown}`,
    statement: `Statement ${shown}`,
    inputFormat: `Input ${shown}`,
    outputFormat: `Output ${shown}`,
    constraints: `Constraints ${shown}`,
    topicIds: [skills.strings.id],
    referenceSolution: reference(slug),
  });
  draft = await addTest(admin, draft, {
    visibility: 'PUBLIC',
    input: `public in ${shown}`,
    expectedOutput: `public out ${shown}`,
    explanation: `why ${shown}`,
  });
  return addTest(admin, draft, {
    input: `${NEVER.hidden} in ${slug}`,
    expectedOutput: `${NEVER.hidden} out ${slug}`,
  });
}

beforeAll(async () => {
  await connectTestDb();
  ctx = buildTestApp({ logger });
  const skills = await setupSkills();
  admin = await makeAdmin(ctx);

  // A challenge on its second version, with a third being written.
  let live = await publish(
    admin,
    await plant(skills, { slug: 'live', title: 'Live', shown: NEVER.old }),
  );
  let draft = await newDraft(admin, live);
  const [oldPublic, oldHidden] = draft.draft.tests.map((t) => t.id);
  draft = await editDraft(admin, draft, {
    title: `Live ${VISIBLE}`,
    statement: `Statement ${VISIBLE}`,
    inputFormat: `Input ${VISIBLE}`,
    outputFormat: `Output ${VISIBLE}`,
    constraints: `Constraints ${VISIBLE}`,
    referenceSolution: reference('live v2'),
  });
  draft = await expectData(
    admin.client.put(url(draft, `/draft/tests/${oldPublic}`), {
      revision: draft.revision,
      visibility: 'PUBLIC',
      input: `public in ${VISIBLE}`,
      expectedOutput: `public out ${VISIBLE}`,
      explanation: `why ${VISIBLE}`,
    }),
  );
  live = await publish(admin, draft, { changeNote: `note ${NEVER.secret}` });
  draft = await editDraft(admin, await newDraft(admin, live), {
    title: `Next ${NEVER.draft}`,
    statement: `Next ${NEVER.draft}`,
    topicIds: [skills['dynamic-programming'].id],
    referenceSolution: reference('live v3'),
  });
  draft = await addTest(admin, draft, {
    visibility: 'PUBLIC',
    input: `public in ${NEVER.draft}`,
    explanation: `why ${NEVER.draft}`,
  });
  await addTest(admin, draft, { input: `${NEVER.hidden} in next`, expectedOutput: NEVER.draft });

  await plant(skills, { slug: 'unpublished', title: 'Unpublished', shown: NEVER.draft });
  const archived = await publish(
    admin,
    await plant(skills, { slug: 'withdrawn', title: 'Withdrawn', shown: NEVER.archived }),
  );
  await expectData(act(admin, archived, 'archive'));

  // Error paths on the admin side, which must not log or echo what was sent.
  const current = await expectData(admin.client.get(url(live)));
  const body = (over) => ({
    revision: current.revision,
    visibility: 'HIDDEN',
    input: `${NEVER.hidden} refused`,
    expectedOutput: NEVER.hidden,
    ...over,
  });
  const refusals = [
    await admin.client.post(url(live, '/draft/tests'), body({ revision: 1 })),
    await admin.client.post(url(live, '/draft/tests'), body({ input: `${NEVER.hidden}\u0000` })),
    await admin.client.post(url(live, '/draft/tests'), body({ extra: NEVER.hidden })),
    await admin.client.post(
      url(live, '/draft/tests'),
      body({ input: NEVER.hidden.repeat(600_000) }),
    ),
  ];
  expect(refusals.map((r) => r.status)).toEqual([409, 400, 400, 413]);
  ids.refusals = refusals;

  const hiddenRecords = await ChallengeTestCase.find({ visibility: 'HIDDEN' }).distinct('_id');
  const secretRecords = await ChallengeTestCase.find({
    _id: { $nin: await publicIdsOfCurrentVersions() },
  }).distinct('_id');
  ids.forbidden = [...hiddenRecords, ...secretRecords, oldPublic, oldHidden].map(String);
  ids.challenge = live.id;
  ids.versions = (await ChallengeVersion.find().distinct('_id')).map(String);

  people.anonymous = await createClient(ctx.app).init();
  const make = async (name, options) => {
    people[name] = (await seedUser(ctx, { email: `${name}@example.com`, ...options })).client;
  };
  await make('student', { role: 'STUDENT' });
  await make('unverified', { role: 'STUDENT', verified: false });
  await make('employer', {});
  await make('suspended', { role: 'STUDENT' });
  await User.updateOne({ email: 'suspended@example.com' }, { status: 'SUSPENDED' });
  const { owner } = await makeOrg(ctx);
  people.member = owner.client;
  expect(await OrganizationMember.countDocuments()).toBe(1);
}, 120_000);
afterAll(disconnectTestDb);

async function publicIdsOfCurrentVersions() {
  const published = await Challenge.find({ status: 'PUBLISHED' }).distinct('currentVersionId');
  const versions = await ChallengeVersion.find({ _id: { $in: published } }).lean();
  return versions.flatMap((v) =>
    v.tests.filter((t) => t.visibility === 'PUBLIC').map((t) => t.testCaseId),
  );
}

/** Every call a non-admin could make that has anything to do with challenges or people. */
function requestsFor(client, testId) {
  const get = (path) => () => client.get(path);
  const revision = { revision: 1 };
  const test = { revision: 1, visibility: 'PUBLIC', input: 'a', expectedOutput: 'b' };
  const challenge = `${ADMIN}/${ids.challenge}`;
  return [
    // The student API, every filter, every kind of address.
    ...[
      '',
      '?limit=1',
      '?difficulty=EASY',
      '?skill=strings',
      '?skill=dsa&skill=dynamic-programming',
      '?q=live',
      '?q=next',
      '?q=withdrawn',
      '?q=zq',
      '?status=DRAFT',
      '/live',
      '/unpublished',
      '/withdrawn',
      `/${ids.challenge}`,
      '/live/versions/1',
      '/live/tests',
      '/live?version=1',
    ].map((path) => get(`/api/challenges${path}`)),
    // Every admin route, with real ids: authorization is the only thing in the way.
    get(ADMIN),
    get(challenge),
    get(`${challenge}/versions/1`),
    get(`${challenge}/versions/1/tests/${testId}`),
    get(`${challenge}/versions/3/tests/${testId}`),
    () => client.post(ADMIN, { title: 'Intruder', difficulty: 'EASY' }),
    () => client.patch(`${challenge}/draft`, { revision: 1, title: 'Intruder' }),
    () => client.post(`${challenge}/draft`, revision),
    () => client.del(`${challenge}/draft`, revision),
    () => client.post(`${challenge}/draft/tests`, test),
    () => client.put(`${challenge}/draft/tests/${testId}`, test),
    () => client.del(`${challenge}/draft/tests/${testId}`, revision),
    () => client.put(`${challenge}/draft/test-order`, { revision: 1, testIds: [testId] }),
    () => client.post(`${challenge}/publish`, revision),
    () => client.post(`${challenge}/archive`, revision),
    () => client.del(challenge, revision),
    // Everything else a signed-in person can read.
    ...[
      '/api/auth/me',
      '/api/skills',
      '/api/skills?q=strings',
      '/api/skills/categories',
      '/api/students/me/profile',
      '/api/students/me/skills',
      '/api/organizations/me',
      '/api/public/profile',
      '/api/health',
    ].map(get),
  ];
}

const found = (text) => Object.values(NEVER).filter((marker) => text.includes(marker));

describe('hidden challenge data', () => {
  it('is really stored, and an administrator can read it (the markers work)', async () => {
    const stored = JSON.stringify([
      await ChallengeVersion.find().select('+referenceSolution').lean(),
      await ChallengeTestCase.find().select('+input +expectedOutput').lean(),
    ]);
    expect(found(stored)).toEqual(Object.keys(NEVER).map((k) => NEVER[k]));
    const detail = JSON.stringify((await admin.client.get(`${ADMIN}/${ids.challenge}`)).body);
    expect(detail).toContain(NEVER.hidden);
    expect(detail).toContain(NEVER.secret);
  });

  it('never reaches anyone else, through any endpoint', async () => {
    const hiddenId = ids.forbidden[0];
    let calls = 0;
    let shown = 0;
    for (const [name, client] of Object.entries(people)) {
      for (const request of requestsFor(client, hiddenId)) {
        const res = await request();
        calls += 1;
        const text = `${res.text}${JSON.stringify(res.headers)}`;
        const where = `${name} ${res.req.method} ${res.req.path} → ${res.status}`;
        expect(res.status, where).toBeLessThan(500);
        expect(found(text), where).toEqual([]);
        for (const id of [...ids.forbidden, ...ids.versions]) {
          // An id the caller put in the address may be echoed by nothing.
          expect(res.text.includes(id), `${where} has record ${id}`).toBe(false);
        }
        expect(res.text, where).not.toMatch(
          /referenceSolution|testCaseId|expectedOutput|inputHash|testCount|hiddenCount/,
        );
        if (res.req.path.startsWith(ADMIN)) expect([401, 403], where).toContain(res.status);
        if (res.text.includes(VISIBLE)) shown += 1;
      }
    }
    expect(calls).toBeGreaterThan(200);
    expect(shown, 'the published content was served').toBeGreaterThan(0);
    // The intruders changed nothing.
    expect(await Challenge.countDocuments()).toBe(3);
  }, 120_000);

  it('is not repeated in the admin errors', () => {
    for (const res of ids.refusals) expect(found(res.text)).toEqual([]);
  });

  it('is never logged, whoever asked', () => {
    const logs = logLines.join('');
    expect(logs).toContain('/api/admin/challenges'); // the requests were logged
    expect(found(logs)).toEqual([]);
    expect(logs).not.toContain(VISIBLE); // no response or request body at all
  });
});
