import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Challenge,
  ChallengeTestCase,
  ChallengeValidation,
  ChallengeVersion,
  OrganizationMember,
  StudentProfile,
  Submission,
  User,
} from '@proofwork/shared/models';
import { claimSubmission, settleSubmission } from '@proofwork/shared/submissions';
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
import {
  SUBMISSIONS,
  createSubmission,
  evaluationData,
  submitBody,
} from '../../test/submissions.js';

/**
 * THE LEAK TEST (testing-strategy, scenario 14). Everything a non-admin must never
 * see is planted with a marker; then every endpoint is called by every kind of caller,
 * and no response or log line may contain a marker or the id of a hidden record.
 *
 * LATER PHASES: add each new student or employer endpoint to `requestsFor`.
 *
 * One exception, by design (P7-10): whoever submitted against a version may still read
 * its PUBLIC content after it was replaced or archived, through their own submission.
 */
const NEVER = {
  hidden: 'zqHIDDENzq', // hidden test inputs and outputs
  secret: 'zqSECRETzq', // reference solutions
  draft: 'zqDRAFTzq', // anything unpublished
  archived: 'zqARCHIVEDzq', // anything about an archived challenge
  old: 'zqOLDzq', // content of a version that has been replaced
};
const VISIBLE = 'zqVISIBLEzq'; // the current published content: the positive control
const SOURCE = 'zqSOURCEzq'; // a student's code: theirs alone, and never logged
/** An organization's private note: its members' alone, and never logged. */
const NOTE = 'zqNOTEzq';
/** What only the owner of the submissions may see, and only under their own. */
const PINNED = [NEVER.old, NEVER.archived];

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

  // A check of the live version whose compiler messages quote the solution.
  const liveVersions = await ChallengeVersion.find({ challengeId: live.id, state: 'PUBLISHED' });
  for (const version of liveVersions) {
    await ChallengeValidation.create({
      challengeId: live.id,
      challengeVersionId: version._id,
      versionNumber: version.number,
      status: 'FAILED',
      reason: 'COMPILATION_FAILED',
      compileOutput: `main.cpp:1: error: ${NEVER.secret}`,
      imageId: 'sha256:test',
      runtime: 'runsc',
      compiler: 'g++ (test)',
      finishedAt: new Date(),
    });
  }

  ids.student = String((await User.findOne({ email: 'student@example.com' }).lean())._id);

  // The member's organization saves the student and writes a note (Phase 12).
  ids.org = String((await OrganizationMember.findOne().lean()).orgId);
  await StudentProfile.updateOne(
    { userId: ids.student },
    { $set: { 'visibility.discoverable': true } },
    { upsert: true },
  );
  const shortlist = `/api/organizations/${ids.org}`;
  const saved = await owner.client.put(`${shortlist}/saved-candidates/${ids.student}`);
  expect(saved.status).toBe(204);
  const noted = await owner.client.post(`${shortlist}/candidates/${ids.student}/notes`, {
    body: NOTE,
  });
  expect(noted.status).toBe(201);

  ids.submissions = {
    old: await submissionFor('live', 1),
    current: await submissionFor('live', 2),
    archived: await submissionFor('withdrawn', 1),
    // Evaluated ones, whose results name every test record of the version.
    evaluated: await evaluate(await submissionFor('live', 2)),
    evaluatedOld: await evaluate(await submissionFor('live', 1)),
  };
}, 120_000);
afterAll(disconnectTestDb);

/** The student's submission against one published version. */
async function submissionFor(slug, number) {
  const challenge = await Challenge.findOne({ slug }).lean();
  const version = await ChallengeVersion.findOne({ challengeId: challenge._id, number }).lean();
  const student = await User.findOne({ email: 'student@example.com' }).lean();
  const created = await createSubmission({
    studentId: student._id,
    challengeId: challenge._id,
    challengeSlug: slug,
    sourceCode: `// ${SOURCE} ${slug} ${number}`,
    challengeSnapshot: {
      challengeVersionId: version._id,
      versionNumber: number,
      difficulty: version.difficulty,
      skillIds: version.skillIds,
      limits: version.limits,
    },
  });
  return String(created._id);
}

/**
 * Store a result as the worker would. It names the hidden test records (which no
 * response may), and quotes the student's code in the compiler's messages (which only
 * the owner's detail view may).
 */
async function evaluate(submissionId) {
  const submission = await Submission.findById(submissionId).lean();
  const version = await ChallengeVersion.findById(
    submission.challengeSnapshot.challengeVersionId,
  ).lean();
  const now = new Date();
  const { token } = await claimSubmission(submissionId, { workerId: 'w', now });
  await settleSubmission(submissionId, {
    token,
    now,
    evaluation: evaluationData({
      compileOutput: `main.cpp:1:1: note: ${SOURCE}`,
      tests: version.tests.map((t) => ({
        testCaseId: t.testCaseId,
        visibility: t.visibility,
        verdict: 'ACCEPTED',
        outputPreview: t.visibility === 'PUBLIC' ? 'printed' : null,
      })),
    }),
  });
  return submissionId;
}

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
    () => client.post(`${challenge}/versions/1/validate`, {}),
    () => client.post(`${challenge}/publish`, revision),
    () => client.post(`${challenge}/archive`, revision),
    () => client.del(challenge, revision),
    // Submissions: the lists, someone's records by id, and refused attempts to submit.
    ...['', '?challenge=live', '?challenge=withdrawn', '?challenge=unpublished'].map((query) =>
      get(`${SUBMISSIONS}${query}`),
    ),
    ...Object.values(ids.submissions).flatMap((id) => [
      get(`${SUBMISSIONS}/${id}`),
      get(`${SUBMISSIONS}/${id}/status`),
      get(`${SUBMISSIONS}/${id}/challenge`),
      () => client.post(`${SUBMISSIONS}/${id}/retry`),
    ]),
    ...[
      { challenge: 'live', version: 1 },
      { challenge: 'live', version: 3 },
      { challenge: 'unpublished' },
      { challenge: 'withdrawn' },
    ].map(
      (over) => () =>
        client.post(SUBMISSIONS, submitBody({ ...over, sourceCode: `// ${SOURCE} refused` })),
    ),
    // Everything else a signed-in person can read.
    ...[
      '/api/auth/me',
      '/api/skills',
      '/api/skills?q=strings',
      '/api/skills/categories',
      '/api/students/me/profile',
      '/api/students/me/skills',
      '/api/admin/evidence',
      '/api/admin/stats',
      '/api/admin/skills',
      '/api/admin/users',
      '/api/admin/audit-logs',
      '/api/admin/operations',
      '/api/admin/organizations',
      '/api/evidence/me',
      '/api/insights/me',
      '/api/candidates?skill=strings',
      '/api/candidates?skill=cpp&status=ASSESSED',
      '/api/evidence/me/skills/strings',
      '/api/evidence/me/skills/cpp?limit=50',
      '/api/evidence/me/skills/dynamic-programming',
      '/api/organizations/me',
      '/api/public/profile',
      '/api/health',
    ].map(get),
    get(`/api/candidates/${ids.student}`),
    get(`/api/candidates/${ids.student}/skills/strings`),
    // The shortlist and notes. Writes by others are refused.
    get(`/api/organizations/${ids.org}/saved-candidates`),
    get(`/api/organizations/${ids.org}/candidates/${ids.student}/notes`),
    () =>
      client.post(`/api/organizations/${ids.org}/candidates/${ids.student}/notes`, { body: '' }),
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
        // Their own evidence names the challenges they submitted to, as submitted.
        const own =
          name === 'student' &&
          (res.req.path.startsWith(SUBMISSIONS) ||
            res.req.path.startsWith('/api/evidence/me/skills/'));
        const allowed = own ? PINNED : [];
        expect(
          found(text).filter((marker) => !allowed.includes(marker)),
          where,
        ).toEqual([]);
        // A note reaches members of its organization, from one address, and no one else.
        expect(text.includes(NOTE), where).toBe(
          name === 'member' && res.req.method === 'GET' && res.req.path.endsWith('/notes'),
        );
        // Source code appears in exactly one place: its owner's detail view.
        const detail = new RegExp(`^${SUBMISSIONS}/[a-f0-9]{24}$`);
        expect(text.includes(SOURCE), where).toBe(
          name === 'student' && res.req.method === 'GET' && detail.test(res.req.path),
        );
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

  it('is not in what the administration pages list, even for an administrator', async () => {
    for (const path of ['stats', 'skills', 'users', 'audit-logs?limit=50', 'operations']) {
      const res = await admin.client.get(`/api/admin/${path}`);
      expect(res.status, path).toBe(200);
      expect(found(res.text), path).toEqual([]);
      expect(res.text, path).not.toContain(SOURCE);
    }
  });

  it('is not repeated in the admin errors', () => {
    for (const res of ids.refusals) expect(found(res.text)).toEqual([]);
  });

  it('is never logged, whoever asked', () => {
    const logs = logLines.join('');
    expect(logs).toContain('/api/admin/challenges'); // the requests were logged
    expect(found(logs)).toEqual([]);
    expect(logs).not.toContain(VISIBLE); // no response or request body at all
    expect(logs).not.toContain(SOURCE);
    expect(logs).not.toContain(NOTE);
  });

  it('gives the owner of a submission that version’s public content, and nothing more', async () => {
    for (const [which, marker] of [
      ['old', NEVER.old],
      ['current', VISIBLE],
      ['archived', NEVER.archived],
    ]) {
      const res = await people.student.get(`${SUBMISSIONS}/${ids.submissions[which]}/challenge`);
      expect(res.status, which).toBe(200);
      expect(res.text).toContain(`Statement ${marker}`);
      expect(res.text).toContain(`public out ${marker}`);
      for (const never of [NEVER.hidden, NEVER.secret, NEVER.draft]) {
        expect(res.text, which).not.toContain(never);
      }
      for (const id of [...ids.forbidden, ...ids.versions]) {
        expect(res.text.includes(id), which).toBe(false);
      }
      expect(res.text).not.toMatch(/referenceSolution|testCaseId|inputHash|testCount|hiddenCount/);
    }
  });
});
