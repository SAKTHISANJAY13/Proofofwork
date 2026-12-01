import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { Submission, User } from '@proofwork/shared/models';
import { claimSubmission, settleSubmission } from '@proofwork/shared/submissions';
import { createLogger } from '../../config/logger.js';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';
import {
  act,
  editDraft,
  expectData,
  get,
  makeAdmin,
  newDraft,
  publish,
  publishableDraft,
  setupSkills,
} from '../../test/challenges.js';
import {
  SOURCE,
  SUBMISSIONS,
  createSubmission,
  evaluationData,
  failSubmission,
  publishChallenge,
  stored,
  submit,
  submitBody,
} from '../../test/submissions.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);
afterEach(() => vi.restoreAllMocks());

const MINUTE = 60_000;
const SECOND = 1000;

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

/** An app, an admin, a published challenge and a verified student. */
async function setup() {
  logLines.length = 0;
  const ctx = buildTestApp({ logger });
  const skills = await setupSkills();
  const admin = await makeAdmin(ctx);
  const challenge = await publishChallenge(admin, skills);
  const student = await person(ctx, 'student');
  return { ctx, skills, admin, challenge, student };
}

const person = (ctx, name, options = {}) =>
  seedUser(ctx, { email: `${name}@example.com`, role: 'STUDENT', ...options });

/** Publish a second version with another statement. */
async function republish(admin, challenge, statement = 'Second statement.') {
  const draft = await editDraft(admin, await newDraft(admin, await get(admin, challenge)), {
    title: 'Sum Two Numbers v2',
    statement,
  });
  return publish(admin, draft);
}

const archive = async (admin, challenge) =>
  expectData(act(admin, await get(admin, challenge), 'archive'));

const later = (ctx, ms) => new Date(ctx.clock.now().getTime() + ms);

const SUMMARY_KEYS = [
  'attempt',
  'canRetry',
  'challenge',
  'createdAt',
  'id',
  'language',
  'retryId',
  'retryOf',
  'state',
  'stateChangedAt',
  'testsPassed',
  'testsTotal',
  'verdict',
  'version',
];

describe('POST /api/submissions', () => {
  it('stores the submission pinned to the version, delivers it and answers 202', async () => {
    const { ctx, challenge, student } = await setup();
    const body = submitBody();

    const res = await student.client.post(SUBMISSIONS, body);

    expect(res.status).toBe(202);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Object.keys(res.body)).toEqual(['data']);
    expect(Object.keys(res.body.data).sort()).toEqual(SUMMARY_KEYS);
    expect(res.body.data).toEqual({
      id: expect.stringMatching(/^[a-f0-9]{24}$/),
      state: 'QUEUED',
      verdict: null,
      testsPassed: null,
      testsTotal: null,
      attempt: 1,
      retryId: null,
      retryOf: null,
      canRetry: false,
      challenge: { slug: 'sum-two-numbers', title: 'Sum Two Numbers', status: 'PUBLISHED' },
      version: 1,
      language: 'cpp17',
      createdAt: ctx.clock.now().toISOString(),
      stateChangedAt: ctx.clock.now().toISOString(),
    });

    const doc = await stored(res.body.data.id);
    expect(String(doc.studentId)).toBe(student.id);
    expect(String(doc.challengeId)).toBe(challenge.id);
    expect(doc).toMatchObject({
      sourceCode: SOURCE,
      sourceBytes: Buffer.byteLength(SOURCE),
      requestId: body.requestId,
      state: 'QUEUED',
      claims: 0,
      verdict: null,
      challengeSnapshot: {
        versionNumber: 1,
        difficulty: 'EASY',
        limits: { timeLimitMs: 1000, memoryLimitMb: 256 },
      },
    });
    expect(doc.challengeSnapshot.skillIds).toHaveLength(2); // the topic and the umbrella
    expect(ctx.submissionQueue.delivered).toEqual([res.body.data.id]);
    expect(doc.dispatch).toMatchObject({ deliveries: 1, nextAttemptAt: later(ctx, MINUTE) });
  });

  it('still answers 202 when the queue is unavailable, and leaves it due soon', async () => {
    const { ctx, student } = await setup();
    ctx.submissionQueue.fail = true;

    const data = await submit(student);

    expect(data.state).toBe('QUEUED');
    expect(await stored(data.id)).toMatchObject({
      claims: 0,
      dispatch: { deliveries: 0, nextAttemptAt: later(ctx, 15 * SECOND) },
    });
    expect(logLines.join('')).toContain('the sweeper will deliver it');
  });

  it('still answers 202 when recording the delivery fails', async () => {
    const { ctx, student } = await setup();
    vi.spyOn(Submission, 'updateOne').mockRejectedValueOnce(new Error('connection lost'));

    const data = await submit(student);

    // Stored and still due, so the sweeper looks at it.
    expect((await stored(data.id)).dispatch.nextAttemptAt).toEqual(ctx.clock.now());
  });

  it('reports failure, delivers nothing and keeps the code out of logs if storing fails', async () => {
    const { ctx, student } = await setup();
    const sourceCode = 'int main() { /* zqFAILSOURCEzq */ }';
    vi.spyOn(Submission, 'create').mockRejectedValueOnce(
      Object.assign(new Error(`write failed for ${sourceCode}`), { op: { sourceCode } }),
    );

    const res = await student.client.post(SUBMISSIONS, submitBody({ sourceCode }));

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL');
    expect(res.text).not.toContain('zqFAILSOURCEzq');
    expect(await Submission.countDocuments()).toBe(0);
    expect(ctx.submissionQueue.delivered).toEqual([]);
    expect(logLines.join('')).toContain('Submission could not be stored');
    expect(logLines.join('')).not.toContain('zqFAILSOURCEzq');
  });

  it('stores the code exactly as sent', async () => {
    const { student } = await setup();
    const sourceCode = '\r\n  // café 漢字 🎉\t<script>alert(1)</script>\r\nint main(){}  \n\n';
    const { id } = await submit(student, { sourceCode });
    expect((await stored(id)).sourceCode).toBe(sourceCode);
  });

  it.each([
    ['anonymous', 401, 'UNAUTHENTICATED'],
    ['unverified', 403, 'EMAIL_NOT_VERIFIED'],
    ['employer', 403, 'FORBIDDEN'],
    ['admin', 403, 'FORBIDDEN'],
    ['suspended', 403, 'ACCOUNT_SUSPENDED'],
  ])('refuses the %s caller with %i and stores nothing', async (who, status, code) => {
    const { ctx, admin } = await setup();
    const callers = {
      anonymous: async () => createClient(ctx.app).init(),
      unverified: async () => (await person(ctx, 'unverified', { verified: false })).client,
      employer: async () => (await person(ctx, 'boss', { role: 'EMPLOYER' })).client,
      admin: async () => admin.client,
      suspended: async () => {
        const { client } = await person(ctx, 'suspended');
        await User.updateOne({ email: 'suspended@example.com' }, { status: 'SUSPENDED' });
        return client;
      },
    };
    const res = await (await callers[who]()).post(SUBMISSIONS, submitBody());
    expect(res.status).toBe(status);
    expect(res.body.error.code).toBe(code);
    expect(await Submission.countDocuments()).toBe(0);
  });

  it('needs the CSRF token', async () => {
    const { student } = await setup();
    const res = await student.client.post(SUBMISSIONS, submitBody(), { csrf: false });
    expect(res.body.error.code).toBe('CSRF_INVALID');
    expect(await Submission.countDocuments()).toBe(0);
  });

  describe('eligibility and version pinning', () => {
    it('answers 404 for a challenge that doesn’t exist or was never published', async () => {
      const { admin, skills, student } = await setup();
      await publishableDraft(admin, skills, { slug: 'draft-only', title: 'Draft only' });
      for (const challenge of ['nothing-here', 'draft-only']) {
        const res = await student.client.post(SUBMISSIONS, submitBody({ challenge }));
        expect(res.status).toBe(404);
        expect(res.body.error.message).toBe('Challenge not found.');
      }
    });

    it('answers 410 for an archived challenge', async () => {
      const { admin, challenge, student } = await setup();
      await archive(admin, challenge);
      const res = await student.client.post(SUBMISSIONS, submitBody());
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe('GONE');
    });

    it.each([1, 3])('answers 409 CHALLENGE_UPDATED for version %i when 2 is current', async (v) => {
      const { admin, challenge, student } = await setup();
      await republish(admin, challenge);
      const res = await student.client.post(SUBMISSIONS, submitBody({ version: v }));
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({
        code: 'CHALLENGE_UPDATED',
        details: { currentVersion: 2 },
      });
      expect(await Submission.countDocuments()).toBe(0);
    });

    it('accepts the current version while a newer one is being drafted', async () => {
      const { admin, challenge, student } = await setup();
      await newDraft(admin, challenge);
      expect((await submit(student)).version).toBe(1);
      const draftVersion = await student.client.post(SUBMISSIONS, submitBody({ version: 2 }));
      expect(draftVersion.body.error.details).toEqual({ currentVersion: 1 });
    });
  });

  describe('validation', () => {
    const marker = 'zqINPUTzq';
    it.each([
      ['no challenge', { challenge: undefined }, 'challenge'],
      ['a bad slug', { challenge: `Bad ${marker}` }, 'challenge'],
      ['no version', { version: undefined }, 'version'],
      ['a text version', { version: '1' }, 'version'],
      ['version zero', { version: 0 }, 'version'],
      ['a fractional version', { version: 1.5 }, 'version'],
      ['no language', { language: undefined }, 'language'],
      ['another language', { language: marker }, 'language'],
      ['no code', { sourceCode: undefined }, 'sourceCode'],
      ['empty code', { sourceCode: '' }, 'sourceCode'],
      ['blank code', { sourceCode: '  \n ' }, 'sourceCode'],
      ['code that isn’t text', { sourceCode: [marker] }, 'sourceCode'],
      ['control characters', { sourceCode: `${marker}\u0000` }, 'sourceCode'],
      ['a lone surrogate', { sourceCode: `${marker}\ud800` }, 'sourceCode'],
      ['65,537 bytes', { sourceCode: `${'é'.repeat(32_768)}x` }, 'sourceCode'],
      ['no request id', { requestId: undefined }, 'requestId'],
      ['a request id that isn’t a UUID', { requestId: marker }, 'requestId'],
      ['a student id', { studentId: '0123456789abcdef01234567' }, ''],
      ['a state', { state: 'COMPLETED' }, ''],
      ['a verdict', { verdict: 'ACCEPTED' }, ''],
      ['a challenge id', { challengeId: '0123456789abcdef01234567' }, ''],
    ])('refuses %s', async (_name, over, path) => {
      const { student } = await setup();
      const res = await student.client.post(SUBMISSIONS, submitBody(over));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details.map((d) => d.path)).toContain(path);
      expect(res.text).not.toContain(marker);
      expect(logLines.join('')).not.toContain(marker);
      expect(await Submission.countDocuments()).toBe(0);
    });

    const sendRaw = (client, body) =>
      client.post(SUBMISSIONS, body, { headers: { 'Content-Type': 'application/json' } });

    it('accepts 64 KB even when every character is escaped (over 100 KB of JSON)', async () => {
      const { student } = await setup();
      const sourceCode = 'x'.repeat(65_536);
      const raw = JSON.stringify(submitBody({ sourceCode: 'PLACEHOLDER' })).replace(
        'PLACEHOLDER',
        '\\u0078'.repeat(65_536),
      );
      expect(raw.length).toBeGreaterThan(390_000);
      const res = await sendRaw(student.client, raw);
      expect(res.status).toBe(202);
      expect((await stored(res.body.data.id)).sourceCode).toBe(sourceCode);
    });

    it('answers 413 for a larger body, without logging it', async () => {
      const { student } = await setup();
      const res = await student.client.post(
        SUBMISSIONS,
        submitBody({ sourceCode: 'zqHUGEzq'.repeat(60_000) }),
      );
      expect(res.status).toBe(413);
      expect(res.text).not.toContain('zqHUGEzq');
      expect(logLines.join('')).not.toContain('zqHUGEzq');
    });

    it('doesn’t read a large body before knowing who sent it', async () => {
      const { ctx } = await setup();
      const anonymous = await createClient(ctx.app).init();
      const res = await anonymous.post(
        SUBMISSIONS,
        submitBody({ sourceCode: 'x'.repeat(500_000) }),
      );
      expect(res.status).toBe(401);
    });

    it('keeps the small limit on every other route, retry included', async () => {
      const { student } = await setup();
      const huge = { padding: 'x'.repeat(150_000) };
      const retry = `${SUBMISSIONS}/0123456789abcdef01234567/retry`;
      expect((await student.client.post(retry, huge)).status).toBe(413);
      expect((await student.client.patch('/api/students/me/profile', huge)).status).toBe(413);
    });

    it('answers malformed JSON without quoting it', async () => {
      const { student } = await setup();
      const res = await sendRaw(student.client, '{"sourceCode": "zqBROKENzq');
      expect(res.body.error.code).toBe('INVALID_JSON');
      expect(res.text).not.toContain('zqBROKENzq');
      expect(logLines.join('')).not.toContain('zqBROKENzq');
    });
  });

  describe('repeating a request (P7-17)', () => {
    it('returns the same submission, stored and delivered once', async () => {
      const { ctx, student } = await setup();
      const body = submitBody();
      const first = await student.client.post(SUBMISSIONS, body);
      const again = await student.client.post(SUBMISSIONS, {
        ...body,
        requestId: body.requestId.toUpperCase(),
      });
      expect(again.status).toBe(202);
      expect(again.body.data).toEqual(first.body.data);
      expect(await Submission.countDocuments()).toBe(1);
      expect(ctx.submissionQueue.delivered).toHaveLength(1);
    });

    it('returns it even after the challenge was updated and archived', async () => {
      const { admin, challenge, student } = await setup();
      const body = submitBody();
      const first = await expectData(student.client.post(SUBMISSIONS, body), 202);
      await republish(admin, challenge);
      expect((await expectData(student.client.post(SUBMISSIONS, body), 202)).id).toBe(first.id);
      await archive(admin, challenge);
      const replay = await expectData(student.client.post(SUBMISSIONS, body), 202);
      expect(replay).toMatchObject({ id: first.id, version: 1 });
      expect(replay.challenge.status).toBe('ARCHIVED');
    });

    it.each([
      ['code', { sourceCode: 'int main(){return 1;}' }],
      ['challenge', { challenge: 'another' }],
      ['version', { version: 2 }],
    ])('answers 409 CONFLICT if the %s differs', async (_what, change) => {
      const { student } = await setup();
      const body = submitBody();
      await student.client.post(SUBMISSIONS, body);
      const res = await student.client.post(SUBMISSIONS, { ...body, ...change });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('CONFLICT');
      expect(await Submission.countDocuments()).toBe(1);
    });

    it('stores one submission when identical requests arrive together', async () => {
      const { ctx, student } = await setup();
      const body = submitBody();
      const results = await Promise.all(
        [0, 1, 2, 3, 4].map(() => student.client.post(SUBMISSIONS, body)),
      );
      expect(results.map((r) => r.status)).toEqual([202, 202, 202, 202, 202]);
      expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
      expect(await Submission.countDocuments()).toBe(1);
      expect(ctx.submissionQueue.delivered).toHaveLength(1);
    });

    it('stores each of several different submissions sent together', async () => {
      const { student } = await setup();
      const results = await Promise.all(
        [0, 1, 2, 3, 4].map((i) =>
          student.client.post(SUBMISSIONS, submitBody({ sourceCode: `// ${i}` })),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([202, 202, 202, 202, 202]);
      expect(await Submission.countDocuments()).toBe(5);
    });

    it('keeps request ids separate between students', async () => {
      const { ctx, student } = await setup();
      const other = await person(ctx, 'other');
      const body = submitBody();
      const mine = await expectData(student.client.post(SUBMISSIONS, body), 202);
      const theirs = await expectData(
        other.client.post(SUBMISSIONS, { ...body, sourceCode: '// theirs' }),
        202,
      );
      expect(theirs.id).not.toBe(mine.id);
    });
  });

  it('allows five a minute, counting retries, replays and refusals together', async () => {
    const { ctx, student } = await setup();
    const body = submitBody();
    const first = await expectData(student.client.post(SUBMISSIONS, body), 202);
    await failSubmission(first.id);
    await expectData(student.client.post(`${SUBMISSIONS}/${first.id}/retry`), 202);
    await student.client.post(SUBMISSIONS, body); // replay
    await student.client.post(SUBMISSIONS, {}); // invalid
    await expectData(student.client.post(SUBMISSIONS, submitBody()), 202);

    for (const request of [
      () => student.client.post(SUBMISSIONS, submitBody()),
      () => student.client.post(`${SUBMISSIONS}/${first.id}/retry`),
    ]) {
      const res = await request();
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
    }
    expect(await Submission.countDocuments()).toBe(3);
    // Reading isn't affected, and nobody else is.
    expect((await student.client.get(SUBMISSIONS)).status).toBe(200);
    const other = await person(ctx, 'other');
    expect((await other.client.post(SUBMISSIONS, submitBody())).status).toBe(202);
  });
});

describe('GET /api/submissions (history)', () => {
  /** Stored directly: more than the rate limit allows through the API. */
  async function seeded() {
    const context = await setup();
    const { ctx, student, challenge } = context;
    const mine = [];
    for (let i = 0; i < 7; i += 1) {
      // Two share each time, so the id has to break the tie.
      const created = await createSubmission({
        studentId: student.id,
        challengeId: challenge.id,
        challengeSlug: i % 3 === 0 ? 'other-one' : 'sum-two-numbers',
        now: later(ctx, Math.floor(i / 2) * SECOND),
        sourceCode: `// zqHISTORYzq ${i}`,
      });
      mine.push(created);
    }
    const stranger = await person(ctx, 'stranger');
    await createSubmission({ studentId: stranger.id });
    const newestFirst = [...mine].sort(
      (a, b) => b.createdAt - a.createdAt || (String(b._id) < String(a._id) ? -1 : 1),
    );
    return { ...context, ids: newestFirst.map((s) => String(s._id)), newestFirst, stranger };
  }

  it('lists only the caller’s submissions, newest first, without source code', async () => {
    const { student, ids } = await seeded();
    const res = await student.client.get(SUBMISSIONS);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.meta).toEqual({ limit: 20, nextCursor: null });
    expect(res.body.data.map((s) => s.id)).toEqual(ids);
    expect(Object.keys(res.body.data[0]).sort()).toEqual(SUMMARY_KEYS);
    expect(res.text).not.toContain('zqHISTORYzq');
    expect(res.text).not.toMatch(/sourceCode|claims|lease|dispatch|studentId|challengeId|skill/);
  });

  it('pages through everything once, with a stable order across equal times', async () => {
    const { student, ids } = await seeded();
    const seen = [];
    let cursor = '';
    do {
      const res = await student.client.get(`${SUBMISSIONS}?limit=3${cursor}`);
      expect(res.body.data.length).toBeLessThanOrEqual(3);
      seen.push(...res.body.data.map((s) => s.id));
      cursor = res.body.meta.nextCursor && `&cursor=${res.body.meta.nextCursor}`;
    } while (cursor);
    expect(seen).toEqual(ids);
  });

  it('filters by challenge', async () => {
    const { student, newestFirst } = await seeded();
    const res = await student.client.get(`${SUBMISSIONS}?challenge=other-one&limit=2`);
    const expected = newestFirst.filter((s) => s.challengeSlug === 'other-one');
    expect(res.body.data.map((s) => s.id)).toEqual(expected.slice(0, 2).map((s) => String(s._id)));
    const rest = await student.client.get(
      `${SUBMISSIONS}?challenge=other-one&limit=2&cursor=${res.body.meta.nextCursor}`,
    );
    expect(rest.body.data.map((s) => s.id)).toEqual([String(expected[2]._id)]);
    const none = await student.client.get(`${SUBMISSIONS}?challenge=never-tried`);
    expect(none.body).toEqual({ data: [], meta: { limit: 20, nextCursor: null } });
  });

  it.each([
    'limit=0',
    'limit=51',
    'limit=abc',
    'challenge=Not%20A%20Slug',
    'challenge=a&challenge=b',
    'cursor=forged',
    'studentId=0123456789abcdef01234567',
    'state=QUEUED',
  ])('refuses ?%s', async (query) => {
    const { student } = await setup();
    const res = await student.client.get(`${SUBMISSIONS}?${query}`);
    expect(res.status).toBe(400);
  });

  it('refuses a tampered cursor and one from another list', async () => {
    const { ctx, student, admin, skills } = await seeded();
    const { nextCursor } = (await student.client.get(`${SUBMISSIONS}?limit=1`)).body.meta;
    const [body, signature] = nextCursor.split('.');
    const forged = Buffer.from(
      JSON.stringify({ sortValue: later(ctx, 10 * MINUTE), _id: 'f'.repeat(24) }),
    ).toString('base64url');
    expect((await student.client.get(`${SUBMISSIONS}?cursor=${forged}.${signature}`)).status).toBe(
      400,
    );
    await publishChallenge(admin, skills, { slug: 'second', title: 'Second' });
    const other = (await student.client.get('/api/challenges?limit=1')).body.meta.nextCursor;
    expect(body).toBeDefined();
    expect((await student.client.get(`${SUBMISSIONS}?cursor=${other}`)).status).toBe(400);
  });
});

describe('one submission', () => {
  async function submitted() {
    const context = await setup();
    const submission = await submit(context.student);
    const base = `${SUBMISSIONS}/${submission.id}`;
    return { ...context, submission, base };
  }

  it('shows its owner the details, source included', async () => {
    const { student, submission, base } = await submitted();
    const res = await student.client.get(base);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toEqual({
      ...submission,
      sourceCode: SOURCE,
      sourceBytes: Buffer.byteLength(SOURCE),
      evaluation: null,
    });
  });

  it('reports its status', async () => {
    const { student, submission, base, ctx } = await submitted();
    await claimSubmission(submission.id, { workerId: 'w', now: ctx.clock.now() });
    const res = await student.client.get(`${base}/status`);
    expect(res.body.data).toEqual({
      id: submission.id,
      state: 'PROCESSING',
      verdict: null,
      testsPassed: null,
      testsTotal: null,
      attempt: 1,
      retryId: null,
      canRetry: false,
      stateChangedAt: ctx.clock.now().toISOString(),
    });
  });

  it('shows a platform failure without a verdict, offering a retry', async () => {
    const { student, submission, base } = await submitted();
    await failSubmission(submission.id);
    const { data } = (await student.client.get(base)).body;
    expect(data).toMatchObject({ state: 'INTERNAL_ERROR', verdict: null, canRetry: true });
    expect(JSON.stringify(data)).not.toMatch(/CLAIMS_EXHAUSTED|claims|failure|lease/);
  });

  it.each(['', '/status', '/challenge', '/retry'])(
    'answers another student’s %s exactly as for one that doesn’t exist',
    async (suffix) => {
      const { ctx, submission, base } = await submitted();
      await failSubmission(submission.id);
      const other = await person(ctx, 'other');
      const send = (path) =>
        suffix === '/retry' ? other.client.post(path) : other.client.get(path);
      const theirs = await send(`${base}${suffix}`);
      const nothing = await send(`${SUBMISSIONS}/0123456789abcdef01234567${suffix}`);
      expect(theirs.status).toBe(404);
      const { requestId: _a, ...a } = theirs.body.error;
      const { requestId: _b, ...b } = nothing.body.error;
      expect(a).toEqual(b);
      expect(await Submission.countDocuments()).toBe(1);
    },
  );

  it.each(['/not-an-id', '/not-an-id/status', '/0123456789abcdef01234567x/challenge'])(
    'refuses %s',
    async (path) => {
      const { student } = await setup();
      expect((await student.client.get(`${SUBMISSIONS}${path}`)).status).toBe(400);
    },
  );
});

describe('an evaluated submission', () => {
  const testId = () => new mongoose.Types.ObjectId();

  /** A result as the worker stores it: two public tests, three hidden. */
  const wrongAnswer = (over = {}) =>
    evaluationData({
      verdict: 'WRONG_ANSWER',
      testsPassed: 3,
      testsTotal: 5,
      score: 60,
      maxCpuTimeMs: 987,
      maxMemoryKb: 987_654,
      firstFailure: { visibility: 'PUBLIC', verdict: 'WRONG_ANSWER' },
      tests: [
        ['PUBLIC', 'ACCEPTED', 3, 1200, '3\n'],
        ['HIDDEN', 'TIME_LIMIT_EXCEEDED', 987, 1300, null],
        ['PUBLIC', 'WRONG_ANSWER', 5, 1100, 'shown output'],
        ['HIDDEN', 'ACCEPTED', 4, 987_654, null],
        ['HIDDEN', 'ACCEPTED', 2, 1000, null],
      ].map(([visibility, verdict, cpuTimeMs, memoryKb, outputPreview]) => ({
        testCaseId: testId(),
        visibility,
        verdict,
        cpuTimeMs,
        wallTimeMs: cpuTimeMs + 1,
        memoryKb,
        outputPreview,
      })),
      ...over,
    });

  async function evaluated(over) {
    const context = await setup();
    const submission = await submit(context.student);
    const now = context.ctx.clock.now();
    const { token } = await claimSubmission(submission.id, { workerId: 'worker-host:1', now });
    const evaluation = wrongAnswer({ now, ...over });
    await settleSubmission(submission.id, { token, now, evaluation });
    const base = `${SUBMISSIONS}/${submission.id}`;
    return { ...context, submission, base, now, evaluation };
  }

  it('shows its verdict and counts in status, history and detail', async () => {
    const { student, base } = await evaluated();
    const expected = {
      state: 'COMPLETED',
      verdict: 'WRONG_ANSWER',
      testsPassed: 3,
      testsTotal: 5,
      canRetry: false,
    };
    expect((await student.client.get(`${base}/status`)).body.data).toMatchObject(expected);
    const [row] = (await student.client.get(SUBMISSIONS)).body.data;
    expect(row).toMatchObject(expected);
    expect(Object.keys(row).sort()).toEqual(SUMMARY_KEYS);
    expect((await student.client.get(base)).body.data).toMatchObject(expected);
  });

  it('details public tests, and counts hidden ones only', async () => {
    const { student, base, now } = await evaluated();
    const { evaluation } = (await student.client.get(base)).body.data;
    expect(evaluation).toEqual({
      compiler: 'g++ (test)',
      evaluatedAt: now.toISOString(),
      compileOutput: null,
      firstFailure: { visibility: 'PUBLIC', verdict: 'WRONG_ANSWER' },
      runtimeError: null,
      // The largest over public tests: not 987 ms or 987654 kB of the hidden ones.
      cpuTimeMs: 5,
      memoryKb: 1200,
      publicTests: [
        {
          number: 1,
          verdict: 'ACCEPTED',
          cpuTimeMs: 3,
          memoryKb: 1200,
          outputTooLarge: false,
          output: '3\n',
          outputTruncated: false,
        },
        {
          number: 2,
          verdict: 'WRONG_ANSWER',
          cpuTimeMs: 5,
          memoryKb: 1100,
          outputTooLarge: false,
          output: 'shown output',
          outputTruncated: false,
        },
      ],
      hiddenTests: { total: 3, passed: 2 },
    });
  });

  it('says nothing about records, the worker or the machine', async () => {
    const { student, base, evaluation } = await evaluated();
    for (const path of [base, `${base}/status`, SUBMISSIONS]) {
      const res = await student.client.get(path);
      expect(res.text).not.toMatch(
        /testCaseId|evaluationId|workerId|worker-host|imageId|sha256|runsc|evaluatorVersion|comparison|studentId|challengeVersionId|score|987654/,
      );
      for (const test of evaluation.tests) {
        expect(res.text).not.toContain(String(test.testCaseId));
      }
    }
  });

  it('shows how a public test crashed, and nothing of a hidden one', async () => {
    const crashed = { signal: null, exitCode: 73 };
    const open = await evaluated({
      verdict: 'RUNTIME_ERROR',
      firstFailure: { visibility: 'PUBLIC', verdict: 'RUNTIME_ERROR' },
      runtimeError: crashed,
    });
    expect((await open.student.client.get(open.base)).body.data.evaluation.runtimeError).toEqual(
      crashed,
    );

    await clearDb();
    // Even if one had been stored.
    const closed = await evaluated({
      verdict: 'RUNTIME_ERROR',
      firstFailure: { visibility: 'HIDDEN', verdict: 'RUNTIME_ERROR' },
      runtimeError: crashed,
    });
    const res = await closed.student.client.get(closed.base);
    expect(res.body.data.evaluation.runtimeError).toBeNull();
    expect(res.text).not.toMatch(/exitCode|"signal"/);
  });

  it('shows the compiler’s messages', async () => {
    const compileOutput = 'main.cpp:1:1: error: expected unqualified-id';
    const { student, base } = await evaluated({
      verdict: 'COMPILATION_ERROR',
      testsPassed: 0,
      compileOutput,
      firstFailure: null,
    });
    expect((await student.client.get(base)).body.data.evaluation.compileOutput).toBe(compileOutput);
  });

  it('can’t be retried', async () => {
    const { student, base } = await evaluated();
    const res = await student.client.post(`${base}/retry`);
    expect(res.status).toBe(409);
    expect(await Submission.countDocuments()).toBe(1);
  });

  it('is only ever the owner’s: others get the same 404', async () => {
    const { ctx, base } = await evaluated();
    const other = await person(ctx, 'other');
    for (const path of [base, `${base}/status`]) {
      const res = await other.client.get(path);
      expect(res.status).toBe(404);
      expect(res.text).not.toContain('shown output');
    }
    expect((await other.client.get(SUBMISSIONS)).body.data).toEqual([]);
  });

  it('never borrows another submission’s result', async () => {
    const { student, submission } = await evaluated();
    const second = await submit(student);
    // A broken record pointing at the first one's evaluation.
    const first = await stored(submission.id);
    await Submission.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(second.id) },
      { $set: { state: 'COMPLETED', verdict: 'ACCEPTED', evaluationId: first.evaluationId } },
    );
    const res = await student.client.get(`${SUBMISSIONS}/${second.id}`);
    expect(res.body.data).toMatchObject({ testsPassed: null, evaluation: null });
  });
});

describe('GET /api/submissions/:id/challenge (pinned version)', () => {
  const page = async (student, id) => student.client.get(`${SUBMISSIONS}/${id}/challenge`);

  it('serves the version that was submitted against, also after updates and archiving', async () => {
    const { admin, challenge, student } = await setup();
    const { id } = await submit(student);
    const first = await expectData(page(student, id));
    expect(first).toMatchObject({
      slug: 'sum-two-numbers',
      version: 1,
      title: 'Sum Two Numbers',
      status: 'PUBLISHED',
      isCurrent: true,
      examples: [{ input: '1 2\n', output: '3\n', explanation: 'One plus two.' }],
    });

    await republish(admin, challenge);
    const replaced = await expectData(page(student, id));
    expect(replaced).toEqual({ ...first, isCurrent: false });
    expect(JSON.stringify(replaced)).not.toContain('Second statement');

    await archive(admin, challenge);
    const archived = await expectData(page(student, id));
    expect(archived).toEqual({ ...first, isCurrent: false, status: 'ARCHIVED' });
    // The ordinary challenge page stays closed, and history still names the version.
    expect((await student.client.get('/api/challenges/sum-two-numbers')).status).toBe(410);
    const [row] = (await student.client.get(SUBMISSIONS)).body.data;
    expect(row.challenge).toEqual({
      slug: 'sum-two-numbers',
      title: 'Sum Two Numbers',
      status: 'ARCHIVED',
    });
  });

  it('has the same public shape as the challenge page, with no hidden test', async () => {
    const { student } = await setup();
    const { id } = await submit(student);
    const pinned = await page(student, id);
    const current = await student.client.get('/api/challenges/sum-two-numbers');
    expect(pinned.body.data).toEqual({
      ...current.body.data,
      status: 'PUBLISHED',
      isCurrent: true,
    });
    // The hidden test is "40 2" → "42": with its newline, so a time of day can't match.
    expect(pinned.text).not.toMatch(/40 2|42\\n|referenceSolution|testCaseId|HIDDEN/);
    expect(pinned.headers['cache-control']).toBe('no-store');
  });
});

describe('POST /api/submissions/:id/retry (P7-11)', () => {
  async function failed() {
    const context = await setup();
    const original = await submit(context.student);
    await failSubmission(original.id);
    context.ctx.submissionQueue.delivered.length = 0;
    const retry = (id = original.id, who = context.student) =>
      who.client.post(`${SUBMISSIONS}/${id}/retry`);
    return { ...context, original, retry };
  }

  it('creates a new queued submission with the same code and version', async () => {
    const { ctx, original, retry } = await failed();
    const before = await stored(original.id);
    ctx.clock.advance(MINUTE);

    const res = await retry();

    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({
      state: 'QUEUED',
      verdict: null,
      attempt: 2,
      retryOf: original.id,
      retryId: null,
      version: 1,
      createdAt: ctx.clock.now().toISOString(),
    });
    const copy = await stored(res.body.data.id);
    for (const field of [
      'studentId',
      'challengeId',
      'challengeSlug',
      'challengeSnapshot',
      'language',
      'sourceCode',
      'sourceHash',
      'sourceBytes',
    ]) {
      expect(copy[field], field).toEqual(before[field]);
    }
    expect(copy.requestId).not.toBe(before.requestId);
    expect(copy).toMatchObject({ claims: 0, lease: null, failure: null });
    // The original is untouched: still failed, its claims still used.
    expect(await stored(original.id)).toEqual(before);
    expect(ctx.submissionQueue.delivered).toEqual([res.body.data.id]);
  });

  it('links the two, and offers no second retry of the original', async () => {
    const { student, original, retry } = await failed();
    const { data } = (await retry()).body;
    const old = (await student.client.get(`${SUBMISSIONS}/${original.id}`)).body.data;
    expect(old).toMatchObject({ state: 'INTERNAL_ERROR', retryId: data.id, canRetry: false });
    const rows = (await student.client.get(SUBMISSIONS)).body.data;
    expect(rows.map((r) => [r.id, r.retryOf, r.retryId])).toEqual(
      expect.arrayContaining([
        [data.id, original.id, null],
        [original.id, null, data.id],
      ]),
    );
  });

  it('returns the same retry however often it is repeated, even at once', async () => {
    const { ctx, retry } = await failed();
    const results = await Promise.all([retry(), retry(), retry()]);
    results.push(await retry());
    expect(results.map((r) => r.status)).toEqual([202, 202, 202, 202]);
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
    expect(await Submission.countDocuments()).toBe(2);
    expect(ctx.submissionQueue.delivered).toHaveLength(1);
  });

  it('can retry a failed retry, counting on', async () => {
    const { retry } = await failed();
    const second = (await retry()).body.data;
    await failSubmission(second.id);
    const third = (await retry(second.id)).body.data;
    expect(third).toMatchObject({ attempt: 3, retryOf: second.id });
  });

  it.each(['QUEUED', 'PROCESSING'])('is refused for a %s submission', async (state) => {
    const { ctx, student } = await setup();
    const { id } = await submit(student);
    if (state === 'PROCESSING') {
      await claimSubmission(id, { workerId: 'w', now: ctx.clock.now() });
    }
    const res = await student.client.post(`${SUBMISSIONS}/${id}/retry`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect(await Submission.countDocuments()).toBe(1);
  });

  it('stays pinned to the old version after the challenge changed and was archived', async () => {
    const { admin, challenge, student, retry } = await failed();
    await republish(admin, challenge);
    await archive(admin, challenge);
    const res = await retry();
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ version: 1, challenge: { status: 'ARCHIVED' } });
    const pinned = await student.client.get(`${SUBMISSIONS}/${res.body.data.id}/challenge`);
    expect(pinned.body.data).toMatchObject({ version: 1, isCurrent: false });
  });

  it('needs a verified email and takes no input', async () => {
    const { student, original, retry } = await failed();
    const body = await student.client.post(`${SUBMISSIONS}/${original.id}/retry`, {
      sourceCode: 'changed',
    });
    expect(body.status).toBe(400);
    await User.updateOne({ _id: student.id }, { emailVerifiedAt: null });
    expect((await retry()).body.error.code).toBe('EMAIL_NOT_VERIFIED');
    expect(await Submission.countDocuments()).toBe(1);
  });
});

describe('source code and logs', () => {
  it('never appears in a log line, whatever happens to the request', async () => {
    const { admin, challenge, student } = await setup();
    const sourceCode = 'int main() { /* zqLOGGEDzq */ }';
    const body = submitBody({ sourceCode });
    const { id } = await expectData(student.client.post(SUBMISSIONS, body), 202);
    await student.client.get(`${SUBMISSIONS}/${id}`);
    await student.client.post(SUBMISSIONS, { ...body, requestId: randomUUID(), version: 9 });
    await archive(admin, challenge);
    await student.client.post(SUBMISSIONS, { ...body, requestId: randomUUID() });
    await failSubmission(id);
    await student.client.post(`${SUBMISSIONS}/${id}/retry`);

    const logs = logLines.join('');
    expect(logs).toContain('/api/submissions');
    expect(logs).not.toContain('zqLOGGEDzq');
  });

  it('is censored if someone ever logs it by mistake', () => {
    logger.info({ sourceCode: 'zqMISTAKEzq', submission: { sourceCode: 'zqMISTAKEzq' } }, 'x');
    logger.info({ req: { body: { sourceCode: 'zqMISTAKEzq' } } }, 'y');
    expect(logLines.join('')).not.toContain('zqMISTAKEzq');
  });
});
